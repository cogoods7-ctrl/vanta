// Builds the ffmpeg commands that render a project.
//
// Large projects are rendered in chunks: the timeline is cut at clip boundaries into pieces that
// each open only a handful of inputs. This keeps memory low on 8 GB machines (one ffmpeg run
// never decodes dozens of 4K streams at once) and gives smooth progress. Chunks are joined with
// the concat demuxer without re-encoding.
//
// Animation (keyframes, transitions, text animations, fades, auto-reframe) comes from the same
// evaluator the preview uses (anim.ts). It is sampled every frame and sent to the ffmpeg filters
// with sendcmd, so the export matches what you saw while editing.
import { type LayerState, type VisualLayer, isAnimated, layerState, sourceTime, trackAt, visualEnd, visualLayers, volumeAt, dipAt, visibleRect } from './anim'
import { buildAss } from './captions'
import { audioFxFilters, gradeFilters, needsGrade } from './grade'
import { type Asset, type BlendMode, type Clip, type Project, clipEnd, findAsset, isGenerated, projectDuration } from './model'

export type OutputFormat = 'mp4-h264' | 'mp4-hevc' | 'mov-prores' | 'gif' | 'm4a' | 'wav' | 'png'

export const FORMAT_INFO: Record<OutputFormat, { ext: string; label: string; video: boolean; audio: boolean }> = {
  'mp4-h264': { ext: 'mp4', label: 'MP4 · H.264', video: true, audio: true },
  'mp4-hevc': { ext: 'mp4', label: 'MP4 · HEVC (smaller files)', video: true, audio: true },
  'mov-prores': { ext: 'mov', label: 'MOV · ProRes 422 (for further editing)', video: true, audio: true },
  gif: { ext: 'gif', label: 'GIF', video: true, audio: false },
  m4a: { ext: 'm4a', label: 'Audio only · M4A', video: false, audio: true },
  wav: { ext: 'wav', label: 'Audio only · WAV', video: false, audio: true },
  png: { ext: 'png', label: 'Still frame · PNG', video: true, audio: false }
}

export interface EncoderOptions {
  /** 'h264_videotoolbox' on macOS (hardware), otherwise 'libx264'. */
  videoEncoder: string
  /** HEVC encoder available on this machine. */
  hevcEncoder?: string
  /** Video bitrate in Mbit/s (hardware encoder) — libx264 uses CRF. */
  bitrateMbps: number
  crf: number
  audioBitrateK: number
}

/** A picture the editor drew (text, shape) for a clip. */
export interface GeneratedImage {
  path: string
  /** Logical size in project pixels (what the layout uses). */
  width: number
  height: number
}

export interface RenderOptions {
  format: OutputFormat
  /** Timeline range to export; whole project when omitted. */
  range?: [number, number]
  overlays: Record<string, GeneratedImage>
  /** Mask image per clip id (white = visible). */
  masks: Record<string, string>
  /** RNNoise model file for speech noise removal. */
  rnnModel: string | null
  /** Integrated loudness target (LUFS) or null. */
  loudness: number | null
  gif?: { width: number; fps: number }
}

export interface RenderChunk {
  t0: number
  t1: number
  args: string[]
  videoOut: string | null
  audioOut: string
}

export interface RenderPlan {
  format: OutputFormat
  duration: number
  frames: number
  /** Files to write before running (filter scripts, command files, subtitles). */
  files: { path: string; content: string }[]
  chunks: RenderChunk[]
  workDir: string
  output: string
  loudness: number | null
  audioBitrateK: number
  gif?: { width: number; fps: number }
  /** Name of the chunk video files' container extension. */
  chunkExt: string
}

const MAX_INPUTS_PER_CHUNK = 8
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
const f3 = (n: number): string => (Math.round(n * 1000) / 1000).toFixed(3)
const f2 = (n: number): string => (Math.round(n * 100) / 100).toString()

function atempoChain(speed: number): string[] {
  const out: string[] = []
  let s = speed
  while (s > 2) {
    out.push('atempo=2')
    s /= 2
  }
  while (s < 0.5) {
    out.push('atempo=0.5')
    s /= 0.5
  }
  if (Math.abs(s - 1) > 1e-3) out.push(`atempo=${s.toFixed(4)}`)
  return out
}

/** Horizontal subject position at source time `s` from the asset's face track. */
export const focusAt = (asset: Asset, s: number): number => trackAt(asset, s).cx

interface AudioLayer {
  clip: Clip
  asset: Asset
  music: boolean
  start: number
  end: number
}

function audioLayers(p: Project): AudioLayer[] {
  const out: AudioLayer[] = []
  for (const t of p.tracks) {
    if (t.muted) continue
    for (const c of p.clips) {
      if (c.trackId !== t.id || c.kind !== 'media' || c.muted || c.freeze) continue
      const asset = findAsset(p, c.assetId)
      if (!asset || !asset.hasAudio || asset.kind === 'image') continue
      if (c.volume <= 0 && !c.keyframes?.volume?.length) continue
      out.push({ clip: c, asset, music: t.kind === 'audio', start: c.start, end: visualEnd(p, c) })
    }
  }
  return out
}

/** Split [a,b] at clip boundaries so no chunk needs more than MAX_INPUTS_PER_CHUNK inputs. */
export function planChunks(p: Project, fps: number, range?: [number, number]): [number, number][] {
  const snap = (t: number): number => Math.round(t * fps) / fps
  const r0 = snap(range ? range[0] : 0)
  const r1 = snap(range ? range[1] : projectDuration(p))
  const spans = [...visualLayers(p).map((l) => [l.start, l.end]), ...audioLayers(p).map((l) => [l.start, l.end])]
  const cuts = [...new Set([r0, ...spans.flat().map(snap), r1])].filter((t) => t >= r0 && t <= r1).sort((a, b) => a - b)
  const active = (a: number, b: number): number => spans.filter(([s, e]) => s < b - 1e-6 && e > a + 1e-6).length
  const chunks: [number, number][] = []
  let start = r0
  for (let i = 1; i < cuts.length; i++) {
    const end = cuts[i]
    const isLast = i === cuts.length - 1
    // Extend the chunk while it stays small; flush when adding the next segment would exceed the cap.
    const next = cuts[i + 1]
    if (isLast || active(start, next) > MAX_INPUTS_PER_CHUNK || next - start > 300) {
      if (end - start > 1 / fps / 2) chunks.push([start, end])
      start = end
    }
  }
  if (!chunks.length && r1 - r0 > 0) chunks.push([r0, r1])
  return chunks
}

const BLEND: Record<Exclude<BlendMode, 'normal'>, { mode: string; neutral: string }> = {
  screen: { mode: 'screen', neutral: '0x000000' },
  lighten: { mode: 'lighten', neutral: '0x000000' },
  add: { mode: 'addition', neutral: '0x000000' },
  difference: { mode: 'difference', neutral: '0x000000' },
  multiply: { mode: 'multiply', neutral: '0xFFFFFF' },
  darken: { mode: 'darken', neutral: '0xFFFFFF' },
  overlay: { mode: 'overlay', neutral: '0x808080' },
  'soft-light': { mode: 'softlight', neutral: '0x808080' },
  'hard-light': { mode: 'hardlight', neutral: '0x808080' }
}

/** Escape a path for use inside a filtergraph option value in single quotes. */
export const escPath = (s: string): string => s.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")

/** Collects sendcmd lines: only emits a command when the value changes. */
class Commands {
  private lines = new Map<string, string[]>()
  private last = new Map<string, string>()
  set(t: number, target: string, cmd: string, value: string): void {
    const key = `${target} ${cmd}`
    if (this.last.get(key) === value) return
    this.last.set(key, value)
    const ts = f3(Math.max(0, t))
    if (!this.lines.has(ts)) this.lines.set(ts, [])
    this.lines.get(ts)!.push(`${target} ${cmd} ${value}`)
  }
  get empty(): boolean {
    return this.lines.size === 0
  }
  toString(): string {
    return [...this.lines.entries()].map(([t, cmds]) => `${t} ${cmds.join(', ')};`).join('\n') + '\n'
  }
}

interface LayerGeom {
  /** Prescaled source size (pixels the chain works at). */
  SW: number
  SH: number
  /** Rotation box side, when the layer ever rotates. */
  box: number
  animatedSize: boolean
  animatedCrop: boolean
  rotates: boolean
  blurs: boolean
  fades: boolean
  static: LayerState
}

/** Sample a layer's state for every output frame in [cs, ce). */
function sampleLayer(p: Project, c: Clip, src: { w: number; h: number }, cs: number, ce: number, fps: number): LayerState[] {
  const n = Math.max(1, Math.round((ce - cs) * fps))
  if (!isAnimated(p, c)) return [layerState(p, c, src, cs)]
  const out: LayerState[] = []
  for (let i = 0; i < n; i++) out.push(layerState(p, c, src, cs + i / fps))
  return out
}

function geometry(samples: LayerState[], W: number, H: number): LayerGeom {
  const s0 = samples[0]
  let maxW = 0
  let maxH = 0
  let animatedSize = false
  let animatedCrop = false
  let rotates = false
  let blurs = false
  let fades = false
  for (const s of samples) {
    maxW = Math.max(maxW, s.rect.w)
    maxH = Math.max(maxH, s.rect.h)
    if (Math.abs(s.rect.w - s0.rect.w) > 0.5 || Math.abs(s.rect.h - s0.rect.h) > 0.5) animatedSize = true
    if (s.crop.l !== s0.crop.l || s.crop.r !== s0.crop.r || s.crop.t !== s0.crop.t || s.crop.b !== s0.crop.b) animatedCrop = true
    if (Math.abs(s.rotation) > 0.01) rotates = true
    if (s.blur > 0.3) blurs = true
    if (s.opacity < 0.999) fades = true
  }
  // Never work at more than ~2.5× the canvas: zooming into 4K footage would otherwise blow up memory.
  const cap = Math.min(1, (Math.max(W, H) * 2.5) / Math.max(maxW, maxH, 1))
  const SW = even(maxW * cap)
  const SH = even(maxH * cap)
  return { SW, SH, box: even(Math.hypot(SW, SH)), animatedSize: animatedSize || cap < 1, animatedCrop, rotates, blurs, fades, static: s0 }
}

/** Cropped size (prescaled px) and the scale factor that brings it to the canvas size. */
function frameDims(s: LayerState, g: LayerGeom): { cw: number; ch: number; cx: number; cy: number; k: number } {
  const cw = Math.max(2, Math.round(g.SW * (1 - s.crop.l - s.crop.r)))
  const ch = Math.max(2, Math.round(g.SH * (1 - s.crop.t - s.crop.b)))
  return { cw, ch, cx: Math.round(g.SW * s.crop.l), cy: Math.round(g.SH * s.crop.t), k: s.rect.w / g.SW }
}

export function buildRenderPlan(p: Project, enc: EncoderOptions, opts: RenderOptions, paths: { workDir: string; fontsDir: string; output: string }): RenderPlan {
  const { width: W, height: H, fps } = p.settings
  const info = FORMAT_INFO[opts.format]
  const withVideo = info.video
  const withAudio = info.audio
  const range: [number, number] = opts.range ?? [0, projectDuration(p)]
  const duration = Math.round((range[1] - range[0]) * fps) / fps
  const frames = Math.round(duration * fps)
  const files: { path: string; content: string }[] = []
  const assPath = `${paths.workDir}/captions.ass`
  const assContent = buildAss(p)
  const hasAss = withVideo && assContent.includes('Dialogue:')
  if (hasAss) files.push({ path: assPath, content: assContent })
  const VL = withVideo ? visualLayers(p) : []
  const AL = withAudio ? audioLayers(p) : []
  const chunkExt = opts.format === 'mov-prores' ? 'mov' : 'mp4'
  const chunks: RenderChunk[] = []

  planChunks(p, fps, opts.range).forEach(([t0, t1], ci) => {
    const len = t1 - t0
    const args: string[] = ['-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats']
    const fg: string[] = []
    args.push('-f', 'lavfi', '-i', `color=c=${p.settings.background.replace('#', '0x')}:s=${W}x${H}:r=${fps}:d=${f3(len)}`)
    args.push('-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${f3(len)}`)
    let input = 2
    let base = '[0:v]'
    const voice: string[] = []
    const music: string[] = []
    const inputFor = new Map<string, number>()

    // Video and audio of a clip are opened as separate inputs: sharing one demuxer between a slow
    // video chain and a fast audio chain can stall ffmpeg's filter graph.
    const openMedia = (c: Clip, a: Asset, cs: number, ce: number, kind: 'v' | 'a'): number => {
      const key = `${c.id}:${kind}`
      if (inputFor.has(key)) return inputFor.get(key)!
      const idx = input++
      const only = kind === 'v' ? ['-an', '-sn', '-dn'] : ['-vn', '-sn', '-dn']
      if (a.kind === 'image') args.push('-loop', '1', '-framerate', String(fps), '-t', f3(ce - cs), '-i', a.path)
      else if (c.freeze) args.push(...only, '-ss', f3(Math.max(0, Math.min(c.in, a.duration - 0.1))), '-t', '0.5', '-i', a.path)
      else args.push(...only, '-ss', f3(Math.max(0, sourceTime(c, cs))), '-t', f3((ce - cs) * c.speed + 0.05), '-i', a.path)
      inputFor.set(key, idx)
      return idx
    }

    // ---------- pictures ----------
    for (const l of VL) {
      const c = l.clip
      const cs = Math.max(l.start, t0)
      const ce = Math.min(l.end, t1)
      if (ce - cs < 1 / fps / 2) continue
      const offset = cs - t0
      const enable = `enable='between(t,${f3(offset)},${f3(offset + ce - cs - 0.0005)})'`

      if (l.kind === 'adjustment') {
        const filters = gradeFilters(c.filters, c.grade, escPath)
        if (c.blur) filters.push(`gblur=sigma=${f2((c.blur * W) / 1080)}`)
        if (!filters.length) continue
        const out = `[adj${ci}_${c.id.replace(/\W/g, '')}]`
        fg.push(`${base}${filters.map((f) => `${f}:${enable}`).join(',')}${out}`)
        base = out
        continue
      }

      if (l.kind === 'dip') {
        const idx = input++
        const dip = dipAt(p, c, c.start)!
        args.push('-f', 'lavfi', '-i', `color=c=${dip.color.replace('#', '0x')}:s=${W}x${H}:r=${fps}:d=${f3(ce - cs)}`)
        const name = `dp${idx}`
        const dc = new Commands()
        for (let i = 0; i < Math.round((ce - cs) * fps); i++) dc.set(i / fps, `colorchannelmixer@${name}`, 'aa', f3(dipAt(p, c, cs + i / fps)?.alpha ?? 0))
        const cmdPath = `${paths.workDir}/c${ci}_${name}.cmd`
        files.push({ path: cmdPath, content: dc.toString() })
        fg.push(`[${idx}:v]setpts=PTS-STARTPTS,sendcmd=f='${escPath(cmdPath)}',format=rgba,colorchannelmixer@${name}=aa=0,setpts=PTS+${f3(offset)}/TB[v${idx}]`)
        fg.push(`${base}[v${idx}]overlay=0:0:eof_action=pass:${enable}[b${idx}]`)
        base = `[b${idx}]`
        continue
      }

      let src: { w: number; h: number }
      let idx: number
      const asset = l.asset
      if (l.kind === 'generated') {
        const g = opts.overlays[c.id]
        if (!g) continue
        idx = input++
        args.push('-loop', '1', '-framerate', String(fps), '-t', f3(ce - cs), '-i', g.path)
        src = { w: g.width, h: g.height }
      } else {
        idx = openMedia(c, asset!, cs, ce, 'v')
        src = { w: asset!.width, h: asset!.height }
      }
      const samples = sampleLayer(p, c, src, cs, ce, fps)
      const g = geometry(samples, W, H)
      const n = `${idx}`
      const cmds = new Commands()
      const chain: string[] = []
      // Time base: clip-local seconds from 0 at `cs`.
      if (c.freeze) chain.push('trim=end_frame=1', 'loop=loop=-1:size=1:start=0', `setpts=N/${fps}/TB`, `trim=duration=${f3(ce - cs)}`)
      else if (l.kind === 'media' && asset!.kind !== 'image') {
        chain.push(`setpts=(PTS-STARTPTS)/${c.speed}`, `fps=${fps}`)
        // Past the end of the source (transition tail without handles): hold the last frame.
        const srcEnd = sourceTime(c, ce)
        if (srcEnd > asset!.duration - 0.02) chain.push(`tpad=stop_mode=clone:stop_duration=${f3(ce - cs)}`)
      } else chain.push('setpts=PTS-STARTPTS')
      const animated = samples.length > 1
      if (animated) chain.push(`sendcmd=f='${escPath(`${paths.workDir}/c${ci}_${n}.cmd`)}'`)
      chain.push(`scale=${g.SW}:${g.SH}:flags=bicubic`)
      if (c.flipH) chain.push('hflip')
      if (c.flipV) chain.push('vflip')

      // Colour, keying and masks (keyed alpha is measured on the ungraded picture).
      const grade = needsGrade(c) ? gradeFilters(c.filters, c.grade, escPath) : []
      const mask = opts.masks[c.id]
      const matte = l.kind === 'media' && c.background && asset?.matte && asset.kind === 'video' ? asset.matte : undefined
      let label = `[${idx}:v]`
      if (c.chroma || mask || matte) {
        const pre = `[p${n}]`
        fg.push(`${label}${chain.join(',')}${pre}`)
        chain.length = 0
        const alphaParts: string[] = []
        let personAlpha: string | null = null
        if (matte) {
          // The matte video follows the clip's own timing (speed, freeze) and size.
          const mi = input++
          if (c.freeze) args.push('-ss', f3(Math.max(0, Math.min(c.in, asset!.duration - 0.1))), '-t', '0.5', '-i', matte.path)
          else args.push('-ss', f3(Math.max(0, sourceTime(c, cs))), '-t', f3((ce - cs) * c.speed + 0.05), '-i', matte.path)
          const mchain = c.freeze
            ? ['trim=end_frame=1', 'loop=loop=-1:size=1:start=0', `setpts=N/${fps}/TB`, `trim=duration=${f3(ce - cs)}`]
            : [`setpts=(PTS-STARTPTS)/${c.speed}`, `fps=${fps}`, `tpad=stop_mode=clone:stop_duration=${f3(ce - cs)}`, `trim=duration=${f3(ce - cs)}`]
          mchain.push(`scale=${g.SW}:${g.SH}:flags=bicubic`, 'format=gray')
          if (c.flipH) mchain.push('hflip')
          if (c.flipV) mchain.push('vflip')
          fg.push(`[${mi}:v]${mchain.join(',')}[mt${n}]`)
          personAlpha = `[mt${n}]`
        }
        if (c.chroma) {
          fg.push(`${pre}split=2[pk${n}][pc${n}]`)
          fg.push(`[pk${n}]format=yuv444p,chromakey=color=${c.chroma.color.replace('#', '0x')}:similarity=${f3(c.chroma.similarity)}:blend=${f3(c.chroma.blend)},format=yuva444p,alphaextract,format=gray[ka${n}]`)
          alphaParts.push(`[ka${n}]`)
          label = `[pc${n}]`
        } else label = pre
        if (matte && personAlpha) {
          const bg = c.background!
          if (bg.mode === 'remove') alphaParts.push(personAlpha)
          else {
            // Person (matte as alpha) over a softened copy of the same picture.
            fg.push(`${label}split=2[pf${n}][pb${n}]`)
            const soft =
              bg.mode === 'blur'
                ? `gblur=sigma=${f2(Math.max(1, ((bg.amount * W) / 1080) * (g.SW / Math.max(1, g.static.rect.w))))}`
                : bg.mode === 'dim'
                  ? `eq=brightness=${f3(-0.35 * bg.amount)}:saturation=${f3(1 - 0.6 * bg.amount)}`
                  : `drawbox=x=0:y=0:w=iw:h=ih:c=${bg.color.replace('#', '0x')}:t=fill`
            fg.push(`[pb${n}]${soft},format=rgba[pbb${n}]`)
            fg.push(`[pf${n}]format=rgba[pfr${n}]`)
            fg.push(`[pfr${n}]${personAlpha}alphamerge[pfa${n}]`)
            fg.push(`[pbb${n}][pfa${n}]overlay=0:0:format=auto[pc2${n}]`)
            label = `[pc2${n}]`
          }
        }
        if (mask) {
          const mi = input++
          args.push('-loop', '1', '-framerate', String(fps), '-t', f3(ce - cs), '-i', mask)
          fg.push(`[${mi}:v]scale=${g.SW}:${g.SH},format=gray,setpts=PTS-STARTPTS[ma${n}]`)
          alphaParts.push(`[ma${n}]`)
        }
        const colour = `[cg${n}]`
        fg.push(`${label}${grade.length ? grade.join(',') : 'null'},format=rgb24${colour}`)
        let alpha = alphaParts[0]
        for (let ai = 1; ai < alphaParts.length; ai++) {
          fg.push(`${alpha}${alphaParts[ai]}blend=all_mode=multiply,format=gray[am${n}_${ai}]`)
          alpha = `[am${n}_${ai}]`
        }
        if (alpha) {
          fg.push(`${colour}${alpha}alphamerge[km${n}]`)
          label = `[km${n}]`
        } else label = colour
      } else chain.push(...grade)

      chain.push('format=rgba')
      const s0 = g.static
      const d0 = frameDims(s0, g)
      // Crop (static or animated).
      const hasCrop = s0.crop.l + s0.crop.r + s0.crop.t + s0.crop.b > 0.0005 || g.animatedCrop
      if (hasCrop) chain.push(`crop@cr${n}=${d0.cw}:${d0.ch}:${d0.cx}:${d0.cy}:exact=1`)
      if (g.rotates) chain.push(`rotate@ro${n}=${f3((s0.rotation * Math.PI) / 180)}:c=none:ow=${g.box}:oh=${g.box}`)
      const scaledSize = (s: LayerState): [number, number] => {
        const d = frameDims(s, g)
        const k = s.rect.w / g.SW
        return g.rotates ? [Math.max(2, Math.round(g.box * k)), Math.max(2, Math.round(g.box * k))] : [Math.max(2, Math.round(d.cw * k)), Math.max(2, Math.round(d.ch * k))]
      }
      // Blur and opacity run before the final resize: filters after a size change can't follow it.
      // Blur is in prescaled pixels here, so divide by the scale still to come.
      const sigma = (s: LayerState): string => f2(Math.max(0.01, s.blur / Math.max(0.05, s.rect.w / g.SW)))
      if (g.blurs) chain.push(`gblur@bl${n}=sigma=${sigma(s0)}`)
      if (g.fades) chain.push(`colorchannelmixer@op${n}=aa=${f3(s0.opacity)}`)
      if (g.animatedSize) {
        const [w0, h0] = scaledSize(s0)
        chain.push(`scale@sc${n}=${w0}:${h0}:flags=bicubic`)
      }
      chain.push(`setpts=PTS+${f3(offset)}/TB`)

      // Position of the picture's top-left on the canvas.
      const position = (s: LayerState): [number, number] => {
        const v = visibleRect(s)
        if (!g.rotates) return [Math.round(v.x), Math.round(v.y)]
        const [bw, bh] = scaledSize(s)
        return [Math.round(v.x + v.w / 2 - bw / 2), Math.round(v.y + v.h / 2 - bh / 2)]
      }
      const [x0, y0] = position(s0)
      if (animated) {
        samples.forEach((s, i) => {
          const tl = i / fps
          const d = frameDims(s, g)
          if (hasCrop) {
            cmds.set(tl, `crop@cr${n}`, 'w', String(d.cw))
            cmds.set(tl, `crop@cr${n}`, 'h', String(d.ch))
            cmds.set(tl, `crop@cr${n}`, 'x', String(d.cx))
            cmds.set(tl, `crop@cr${n}`, 'y', String(d.cy))
          }
          if (g.rotates) cmds.set(tl, `rotate@ro${n}`, 'angle', f3((s.rotation * Math.PI) / 180))
          if (g.animatedSize) {
            const [w, h] = scaledSize(s)
            cmds.set(tl, `scale@sc${n}`, 'w', String(w))
            cmds.set(tl, `scale@sc${n}`, 'h', String(h))
          }
          if (g.blurs) cmds.set(tl, `gblur@bl${n}`, 'sigma', sigma(s))
          if (g.fades) cmds.set(tl, `colorchannelmixer@op${n}`, 'aa', f3(s.opacity))
          const [x, y] = position(s)
          cmds.set(tl, `overlay@ov${n}`, 'x', String(x))
          cmds.set(tl, `overlay@ov${n}`, 'y', String(y))
        })
        files.push({ path: `${paths.workDir}/c${ci}_${n}.cmd`, content: cmds.toString() })
      }
      fg.push(`${label}${chain.join(',')}[v${n}]`)
      const blend = c.blend && c.blend !== 'normal' ? BLEND[c.blend] : null
      if (blend) {
        const ni = input++
        args.push('-f', 'lavfi', '-i', `color=c=${blend.neutral}:s=${W}x${H}:r=${fps}:d=${f3(len)}`)
        fg.push(`[${ni}:v][v${n}]overlay@ov${n}=x=${x0}:y=${y0}:eof_action=pass:${enable},format=gbrp[ly${n}]`)
        fg.push(`${base}format=gbrp[bs${n}]`)
        fg.push(`[bs${n}][ly${n}]blend=all_mode=${blend.mode}:${enable},format=yuv420p[b${n}]`)
      } else {
        fg.push(`${base}[v${n}]overlay@ov${n}=x=${x0}:y=${y0}:eof_action=pass:${enable}[b${n}]`)
      }
      base = `[b${n}]`
    }

    // ---------- sound ----------
    for (const l of AL) {
      const c = l.clip
      const cs = Math.max(l.start, t0)
      const ce = Math.min(l.end, t1)
      if (ce - cs < 1 / fps / 2) continue
      const idx = openMedia(c, l.asset, cs, ce, 'a')
      const n = `${idx}`
      const acmds = new Commands()
      // asendcmd sits after atempo so its times are timeline-local.
      const chain = ['asetpts=PTS-STARTPTS', ...atempoChain(c.speed), 'aformat=sample_rates=48000:channel_layouts=stereo', `asendcmd=f='${escPath(`${paths.workDir}/a${ci}_${n}.cmd`)}'`]
      chain.push(...audioFxFilters(c.audioFx, opts.rnnModel, escPath))
      chain.push(`volume@vo${n}=${f3(volumeAt(p, c, cs))}`)
      // Volume envelope every 20 ms (fades, keyframes, transitions).
      for (let tl = 0; tl < ce - cs; tl += 0.02) acmds.set(tl, `volume@vo${n}`, 'volume', f3(volumeAt(p, c, cs + tl)))
      files.push({ path: `${paths.workDir}/a${ci}_${n}.cmd`, content: acmds.empty ? '0.000 volume@vo' + n + ' volume 1;\n' : acmds.toString() })
      if (sourceTime(c, ce) > l.asset.duration - 0.02) chain.push('apad')
      chain.push(`atrim=0:${f3(ce - cs)}`)
      const ms = Math.round((cs - t0) * 1000)
      if (ms > 0) chain.push(`adelay=${ms}:all=1`)
      fg.push(`[${idx}:a]${chain.join(',')}[a${n}]`)
      ;(l.music ? music : voice).push(`[a${n}]`)
    }

    // Captions (subtitle timestamps are absolute, so shift into project time and back).
    if (withVideo) {
      if (hasAss) {
        fg.push(`${base}setpts=PTS+${f3(t0)}/TB,subtitles=filename='${escPath(assPath)}':fontsdir='${escPath(paths.fontsDir)}',setpts=PTS-STARTPTS[sub]`)
        base = '[sub]'
      }
      fg.push(`${base}format=${opts.format === 'mov-prores' ? 'yuv422p10le' : 'yuv420p'}[vout]`)
    }
    // Mix: voice + (optionally ducked) music on top of silence.
    const audio = p.audio
    const mixIn: string[] = ['[1:a]']
    if (voice.length && music.length && audio?.duck) {
      fg.push(`${voice.join('')}amix=inputs=${voice.length}:normalize=0:duration=longest,asplit=2[vmix][vside]`)
      fg.push(`${music.join('')}amix=inputs=${music.length}:normalize=0:duration=longest[mmix]`)
      const ratio = 2 + audio.duckAmount * 18
      fg.push(`[mmix][vside]sidechaincompress=threshold=0.02:ratio=${f2(ratio)}:attack=30:release=600:makeup=1[mduck]`)
      mixIn.push('[vmix]', '[mduck]')
    } else mixIn.push(...voice, ...music)
    fg.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:normalize=0:dropout_transition=0:duration=first,atrim=0:${f3(len)}[aout]`)

    const filterPath = `${paths.workDir}/chunk${ci}.filter`
    files.push({ path: filterPath, content: fg.join(';\n') })
    const videoOut = withVideo ? `${paths.workDir}/chunk${ci}.${chunkExt}` : null
    const audioOut = `${paths.workDir}/chunk${ci}.wav`
    args.push('-filter_complex_script', filterPath)
    if (videoOut) {
      const nFrames = Math.round(t1 * fps) - Math.round(t0 * fps)
      args.push('-map', '[vout]', '-frames:v', String(nFrames), '-r', String(fps))
      args.push(...videoCodecArgs(opts.format, enc))
      args.push('-an', videoOut)
    }
    args.push('-map', '[aout]', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-vn', audioOut)
    chunks.push({ t0, t1, args, videoOut, audioOut })
  })

  const q = (s: string): string => `file '${s.replace(/'/g, "'\\''")}'`
  files.push({ path: `${paths.workDir}/video.txt`, content: chunks.filter((c) => c.videoOut).map((c) => q(c.videoOut!)).join('\n') + '\n' })
  files.push({ path: `${paths.workDir}/audio.txt`, content: chunks.map((c) => q(c.audioOut)).join('\n') + '\n' })
  return { format: opts.format, duration, frames, files, chunks, workDir: paths.workDir, output: paths.output, loudness: opts.loudness, audioBitrateK: enc.audioBitrateK, gif: opts.gif, chunkExt }
}

function videoCodecArgs(format: OutputFormat, enc: EncoderOptions): string[] {
  if (format === 'mov-prores') return ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le']
  // GIF and PNG stills go through a near-lossless intermediate.
  if (format === 'gif' || format === 'png') return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p']
  if (format === 'mp4-hevc') {
    const e = enc.hevcEncoder ?? 'libx265'
    if (e === 'hevc_videotoolbox') return ['-c:v', e, '-b:v', `${Math.round(enc.bitrateMbps * 0.6)}M`, '-allow_sw', '1', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p']
    return ['-c:v', 'libx265', '-preset', 'fast', '-crf', String(enc.crf + 4), '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p']
  }
  if (enc.videoEncoder === 'h264_videotoolbox')
    return ['-c:v', 'h264_videotoolbox', '-b:v', `${enc.bitrateMbps}M`, '-maxrate', `${Math.round(enc.bitrateMbps * 1.5)}M`, '-bufsize', `${enc.bitrateMbps * 2}M`, '-profile:v', 'high', '-allow_sw', '1', '-pix_fmt', 'yuv420p']
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(enc.crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p']
}

/** Arguments for the final step that joins the chunks into the output file. */
export function finalArgs(plan: RenderPlan, audioFilter: string | null): string[][] {
  const w = plan.workDir
  const head = ['-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats']
  const audioIn = ['-f', 'concat', '-safe', '0', '-i', `${w}/audio.txt`]
  const videoIn = ['-f', 'concat', '-safe', '0', '-i', `${w}/video.txt`]
  const af = audioFilter ? ['-af', audioFilter] : []
  const t = ['-t', f3(plan.duration)]
  switch (plan.format) {
    case 'm4a':
      return [[...head, ...audioIn, ...af, '-c:a', 'aac', '-b:a', `${plan.audioBitrateK}k`, ...t, plan.output]]
    case 'wav':
      return [[...head, ...audioIn, ...af, '-c:a', 'pcm_s16le', ...t, plan.output]]
    case 'png':
      return [[...head, ...videoIn, '-frames:v', '1', '-update', '1', plan.output]]
    case 'gif': {
      const g = plan.gif ?? { width: 540, fps: 15 }
      const vf = `fps=${g.fps},scale=${g.width}:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[pal];[b][pal]paletteuse=dither=bayer:bayer_scale=4`
      return [[...head, ...videoIn, '-filter_complex', vf, ...t, plan.output]]
    }
    case 'mov-prores':
      return [[...head, ...videoIn, ...audioIn, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', ...af, '-c:a', 'pcm_s16le', ...t, plan.output]]
    default:
      return [[...head, ...videoIn, ...audioIn, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', ...af, '-c:a', 'aac', '-b:a', `${plan.audioBitrateK}k`, ...t, '-movflags', '+faststart', plan.output]]
  }
}

/** Visible clips (for callers that need to pre-draw text/shape pictures). */
export function generatedClips(p: Project): Clip[] {
  return p.clips.filter((c) => isGenerated(c) && !p.tracks.find((t) => t.id === c.trackId)?.hidden)
}

export { clipEnd }
export type { VisualLayer }
