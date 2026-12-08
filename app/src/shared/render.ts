// Builds the ffmpeg commands that render a project.
//
// Large projects are rendered in chunks: the timeline is cut at clip boundaries into pieces that
// each open only a handful of inputs. This keeps memory low on 8 GB machines (one ffmpeg run
// never decodes dozens of 4K streams at once) and gives smooth progress. Chunks are joined with
// the concat demuxer without re-encoding.
import { buildAss } from './captions'
import { type Asset, type Clip, type Project, clipEnd, clipRect, findAsset, projectDuration } from './model'

export interface EncoderOptions {
  /** 'h264_videotoolbox' on macOS (hardware), otherwise 'libx264'. */
  videoEncoder: string
  /** Video bitrate in Mbit/s (hardware encoder) — libx264 uses CRF. */
  bitrateMbps: number
  crf: number
  audioBitrateK: number
}

export interface RenderChunk {
  t0: number
  t1: number
  filterPath: string
  filterScript: string
  args: string[]
  videoOut: string
  audioOut: string
}

export interface RenderPlan {
  duration: number
  frames: number
  assPath: string
  assContent: string
  chunks: RenderChunk[]
  concatVideoList: string
  concatAudioList: string
  finalArgs: string[]
}

const MAX_INPUTS_PER_CHUNK = 6
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
const f3 = (n: number): string => (Math.round(n * 1000) / 1000).toFixed(3)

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
export function focusAt(asset: Asset, s: number): number {
  const samples = asset.faceTrack?.samples
  if (!samples?.length) return 0.5
  if (s <= samples[0].t) return samples[0].cx
  for (let i = 1; i < samples.length; i++) {
    const b = samples[i]
    if (s <= b.t) {
      const a = samples[i - 1]
      const k = (s - a.t) / Math.max(1e-6, b.t - a.t)
      return a.cx + (b.cx - a.cx) * k
    }
  }
  return samples[samples.length - 1].cx
}

interface Layer {
  clip: Clip
  asset: Asset
  video: boolean
  audio: boolean
}

function layers(p: Project): Layer[] {
  const trackOrder = [...p.tracks].reverse() // back to front
  const out: Layer[] = []
  for (const t of trackOrder) {
    for (const c of p.clips.filter((x) => x.trackId === t.id && x.kind === 'media').sort((a, b) => a.start - b.start)) {
      const asset = findAsset(p, c.assetId)
      if (!asset) continue
      const video = t.kind === 'video' && !t.hidden && asset.kind !== 'audio'
      const audio = !t.muted && !c.muted && c.volume > 0 && asset.hasAudio && asset.kind !== 'image'
      if (video || audio) out.push({ clip: c, asset, video, audio })
    }
  }
  return out
}

/** Split [0,duration] at clip boundaries so no chunk needs more than MAX_INPUTS_PER_CHUNK inputs. */
export function planChunks(p: Project, fps: number): [number, number][] {
  const duration = projectDuration(p)
  const L = layers(p)
  const snap = (t: number): number => Math.round(t * fps) / fps
  const cuts = [...new Set([0, ...L.flatMap((l) => [snap(l.clip.start), snap(clipEnd(l.clip))]), snap(duration)])]
    .filter((t) => t >= 0 && t <= snap(duration))
    .sort((a, b) => a - b)
  const active = (a: number, b: number): number =>
    L.filter((l) => l.clip.start < b - 1e-6 && clipEnd(l.clip) > a + 1e-6).length
  const chunks: [number, number][] = []
  let start = 0
  for (let i = 1; i < cuts.length; i++) {
    const end = cuts[i]
    const isLast = i === cuts.length - 1
    // Extend the chunk while it stays small; flush when adding the next segment would exceed the cap.
    const next = cuts[i + 1]
    if (isLast || active(start, next) > MAX_INPUTS_PER_CHUNK || next - start > 600) {
      if (end - start > 1 / fps / 2) chunks.push([start, end])
      start = end
    }
  }
  if (!chunks.length && duration > 0) chunks.push([0, snap(duration)])
  return chunks
}

export function buildRenderPlan(
  p: Project,
  opts: EncoderOptions,
  paths: { workDir: string; fontsDir: string; output: string }
): RenderPlan {
  const { width: W, height: H, fps } = p.settings
  const duration = Math.round(projectDuration(p) * fps) / fps
  const frames = Math.round(duration * fps)
  const assPath = `${paths.workDir}/overlay.ass`
  const assContent = buildAss(p)
  const hasAss = assContent.includes('Dialogue:')
  const L = layers(p)
  const chunks: RenderChunk[] = []

  planChunks(p, fps).forEach(([t0, t1], ci) => {
    const len = t1 - t0
    const args: string[] = ['-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats']
    const fg: string[] = []
    args.push('-f', 'lavfi', '-i', `color=c=${p.settings.background.replace('#', '0x')}:s=${W}x${H}:r=${fps}:d=${f3(len)}`)
    args.push('-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${f3(len)}`)
    let input = 2
    let base = '[0:v]'
    const audioLabels: string[] = ['[1:a]']

    for (const l of L) {
      const c = l.clip
      const cs = Math.max(c.start, t0)
      const ce = Math.min(clipEnd(c), t1)
      if (ce - cs < 1 / fps / 2) continue
      const srcIn = c.in + (cs - c.start) * c.speed
      const srcDur = (ce - cs) * c.speed
      const offset = cs - t0
      const idx = input++
      if (l.asset.kind === 'image') args.push('-loop', '1', '-framerate', String(fps), '-t', f3(ce - cs), '-i', l.asset.path)
      else args.push('-ss', f3(srcIn), '-t', f3(srcDur), '-i', l.asset.path)

      if (l.video) {
        const r = clipRect(c, l.asset.width, l.asset.height, W, H)
        const sw = even(r.w)
        const sh = even(r.h)
        const chain: string[] = [`setpts=(PTS-STARTPTS)/${c.speed}`, `fps=${fps}`, `scale=${sw}:${sh}:flags=bicubic`]
        const { brightness, contrast, saturation } = c.filters
        if (brightness !== 0 || contrast !== 1 || saturation !== 1)
          chain.push(`eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}`)
        let ox = Math.round(r.x)
        const oy = Math.round(r.y)
        if (c.reframe && l.asset.faceTrack && sw > W) {
          // Follow the subject: crop a canvas-wide window that slides with the face track.
          const cmds: string[] = []
          const step = 0.1
          for (let t = 0; t <= ce - cs + 1e-6; t += step) {
            const fx = focusAt(l.asset, srcIn + t * c.speed)
            const x = Math.min(sw - W, Math.max(0, Math.round(fx * sw - W / 2)))
            cmds.push(`${t.toFixed(2)} crop@rf${idx} x ${x - (x % 2)}`)
          }
          const x0 = Math.min(sw - W, Math.max(0, Math.round(focusAt(l.asset, srcIn) * sw - W / 2)))
          chain.push(`sendcmd=c='${cmds.join(';')}'`, `crop@rf${idx}=${W}:${sh}:${x0 - (x0 % 2)}:0`)
          ox = 0
        }
        if (c.transform.rotation) chain.push(`rotate=${((c.transform.rotation * Math.PI) / 180).toFixed(5)}:c=none:ow=rotw(iw):oh=roth(ih)`)
        chain.push('format=yuva420p')
        const localStart = cs - c.start
        if (c.fadeIn > 0 && localStart < c.fadeIn) chain.push(`fade=t=in:st=0:d=${f3(c.fadeIn - localStart)}:alpha=1`)
        const fadeOutStart = clipEnd(c) - c.fadeOut - cs
        if (c.fadeOut > 0 && fadeOutStart < ce - cs) chain.push(`fade=t=out:st=${f3(Math.max(0, fadeOutStart))}:d=${f3(Math.min(c.fadeOut, ce - cs))}:alpha=1`)
        chain.push(`setpts=PTS+${f3(offset)}/TB`)
        fg.push(`[${idx}:v]${chain.join(',')}[v${idx}]`)
        const out = `[b${idx}]`
        fg.push(`${base}[v${idx}]overlay=x=${ox}:y=${oy}:eof_action=pass:enable='between(t,${f3(offset)},${f3(offset + ce - cs)})'${out}`)
        base = out
      }
      if (l.audio) {
        const chain = ['asetpts=PTS-STARTPTS', ...atempoChain(c.speed), 'aformat=sample_rates=48000:channel_layouts=stereo']
        if (c.volume !== 1) chain.push(`volume=${c.volume.toFixed(3)}`)
        const localStart = cs - c.start
        if (c.fadeIn > 0 && localStart < c.fadeIn) chain.push(`afade=t=in:st=0:d=${f3(c.fadeIn - localStart)}`)
        const fadeOutStart = clipEnd(c) - c.fadeOut - cs
        if (c.fadeOut > 0 && fadeOutStart < ce - cs) chain.push(`afade=t=out:st=${f3(Math.max(0, fadeOutStart))}:d=${f3(Math.min(c.fadeOut, ce - cs))}`)
        const ms = Math.round(offset * 1000)
        if (ms > 0) chain.push(`adelay=${ms}:all=1`)
        fg.push(`[${idx}:a]${chain.join(',')}[a${idx}]`)
        audioLabels.push(`[a${idx}]`)
      }
    }

    // Burn text overlays + captions. Subtitle timestamps are absolute, so shift into project time and back.
    if (hasAss) {
      const esc = (s: string): string => s.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
      fg.push(`${base}setpts=PTS+${f3(t0)}/TB,subtitles=filename='${esc(assPath)}':fontsdir='${esc(paths.fontsDir)}',setpts=PTS-STARTPTS[sub]`)
      base = '[sub]'
    }
    fg.push(`${base}format=yuv420p[vout]`)
    fg.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:normalize=0:dropout_transition=0:duration=first,atrim=0:${f3(len)}[aout]`)

    const filterPath = `${paths.workDir}/chunk${ci}.filter`
    const videoOut = `${paths.workDir}/chunk${ci}.mp4`
    const audioOut = `${paths.workDir}/chunk${ci}.wav`
    const nFrames = Math.round(t1 * fps) - Math.round(t0 * fps)
    args.push('-filter_complex_script', filterPath)
    args.push('-map', '[vout]', '-frames:v', String(nFrames), '-r', String(fps))
    if (opts.videoEncoder === 'h264_videotoolbox')
      args.push('-c:v', 'h264_videotoolbox', '-b:v', `${opts.bitrateMbps}M`, '-maxrate', `${Math.round(opts.bitrateMbps * 1.5)}M`, '-bufsize', `${opts.bitrateMbps * 2}M`, '-profile:v', 'high', '-allow_sw', '1')
    else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(opts.crf), '-profile:v', 'high')
    args.push('-pix_fmt', 'yuv420p', '-an', videoOut)
    args.push('-map', '[aout]', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-vn', audioOut)
    chunks.push({ t0, t1, filterPath, filterScript: fg.join(';\n'), args, videoOut, audioOut })
  })

  const q = (s: string): string => `file '${s.replace(/'/g, "'\\''")}'`
  const concatVideoList = chunks.map((c) => q(c.videoOut)).join('\n') + '\n'
  const concatAudioList = chunks.map((c) => q(c.audioOut)).join('\n') + '\n'
  const finalArgs = [
    '-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats',
    '-f', 'concat', '-safe', '0', '-i', `${paths.workDir}/video.txt`,
    '-f', 'concat', '-safe', '0', '-i', `${paths.workDir}/audio.txt`,
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', `${opts.audioBitrateK}k`,
    '-t', f3(duration), '-movflags', '+faststart', paths.output
  ]
  return { duration, frames, assPath, assContent, chunks, concatVideoList, concatAudioList, finalArgs }
}
