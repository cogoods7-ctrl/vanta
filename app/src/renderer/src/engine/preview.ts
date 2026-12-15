// Real-time preview: composites the timeline onto a <canvas> using pooled <video>/<audio>/<img>
// elements. Elements are created only for clips near the playhead and released afterwards, so
// long timelines don't exhaust memory on an 8 GB machine.
//
// Geometry, opacity, blur, transitions and animations come from shared/anim.ts, the same code the
// exporter samples, and colour comes from the WebGL engine that mirrors the export filters.
import { type CaptionFrame, projectCaptionFrames } from '@shared/captions'
import { type LayerState, dipAt, layerState, sourceTime, visibleRect, visualEnd, visualLayers, volumeAt } from '@shared/anim'
import { type Asset, type BlendMode, type Clip, type Project, clipEnd, findAsset, isGenerated, projectDuration } from '@shared/model'
import { clipPicture, maskAlpha, maxScale } from './generated'
import { glfx, needsFx } from './glfx'

type MediaEl = HTMLVideoElement | HTMLAudioElement | HTMLImageElement

interface AudioChain {
  source: MediaElementAudioSourceNode
  low: BiquadFilterNode
  mid: BiquadFilterNode
  high: BiquadFilterNode
  gain: GainNode
}

interface Slot {
  clipId: string
  assetId: string
  src: string
  el: MediaEl
  lastUsed: number
  audio?: AudioChain
  /** Person matte video, played in step with `el` (background effects). */
  matte?: HTMLVideoElement
  mattePath?: string
}

const PRELOAD_AHEAD = 1.5
const MAX_SLOTS = 8

const COMPOSITE: Record<Exclude<BlendMode, 'normal'>, GlobalCompositeOperation> = {
  screen: 'screen',
  multiply: 'multiply',
  overlay: 'overlay',
  lighten: 'lighten',
  darken: 'darken',
  add: 'lighter',
  difference: 'difference',
  'soft-light': 'soft-light',
  'hard-light': 'hard-light'
}

let audioCtx: AudioContext | null = null
function ac(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext({ latencyHint: 'playback' })
  return audioCtx
}

export class PreviewEngine {
  private ctx: CanvasRenderingContext2D
  private slots = new Map<string, Slot>()
  private project!: Project
  private captions: CaptionFrame[] = []
  private time = 0
  private playing = false
  /** Shuttle speed (J/K/L): 1, 2, 4 forward; negative plays backwards. */
  private rate = 1
  private raf = 0
  private clockStart = 0
  private clockOrigin = 0
  private dirty = true
  private lastSeekAt = new Map<string, number>()
  private scratch = document.createElement('canvas')
  private bgCanvas = document.createElement('canvas')
  private fgCanvas = document.createElement('canvas')
  private matteCanvas = document.createElement('canvas')
  private duck = 1
  onTime: (t: number) => void = () => undefined
  onEnded: () => void = () => undefined

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })!
    this.raf = requestAnimationFrame(this.loop)
    const fx = glfx()
    if (fx) fx.onLutLoaded = () => (this.dirty = true)
  }

  destroy(): void {
    cancelAnimationFrame(this.raf)
    for (const s of this.slots.values()) this.release(s)
    this.slots.clear()
  }

  setProject(p: Project): void {
    const sizeChanged = !this.project || p.settings.width !== this.project.settings.width || p.settings.height !== this.project.settings.height
    this.project = p
    this.captions = projectCaptionFrames(p)
    if (sizeChanged) this.resize()
    this.dirty = true
  }

  /** Canvas pixels per project pixel. */
  get scale(): number {
    return this.canvas.width / (this.project?.settings.width || 1)
  }

  resize(): void {
    if (!this.project) return
    const rect = this.canvas.getBoundingClientRect()
    // Render at display size (capped): full 1080x1920 compositing is too slow on Intel Iris graphics.
    const scale = Math.min(1, (rect.height || 640) / this.project.settings.height) * Math.min(window.devicePixelRatio, 1.5)
    this.canvas.width = Math.max(2, Math.round(this.project.settings.width * scale))
    this.canvas.height = Math.max(2, Math.round(this.project.settings.height * scale))
    this.dirty = true
  }

  seek(t: number): void {
    this.time = t
    if (this.playing) {
      this.clockOrigin = t
      this.clockStart = performance.now()
    }
    this.dirty = true
  }

  play(rate = 1): void {
    void audioCtx?.resume()
    if (this.playing && rate === this.rate) return
    if (rate > 0 && this.time >= projectDuration(this.project) - 0.05) this.time = 0
    this.rate = rate
    this.playing = true
    this.clockOrigin = this.time
    this.clockStart = performance.now()
  }

  get shuttle(): number {
    return this.playing ? this.rate : 0
  }

  pause(): void {
    this.playing = false
    this.rate = 1
    for (const s of this.slots.values()) if (!(s.el instanceof HTMLImageElement)) s.el.pause()
    this.dirty = true
  }

  /** Called when an asset gets a proxy so playback switches to the lighter file. */
  invalidateAsset(id: string): void {
    for (const s of [...this.slots.values()]) if (s.assetId === id) this.drop(s.clipId)
    this.dirty = true
  }

  /** Force a redraw (e.g. after a LUT or font finished loading). */
  redraw(): void {
    this.dirty = true
  }

  /** Where a clip sits right now, in project pixels (for on-canvas handles). */
  layerOf(c: Clip): LayerState | null {
    if (!this.project || c.kind === 'adjustment') return null
    const t = this.time
    if (t < c.start || t >= clipEnd(c)) return null
    let src: { w: number; h: number }
    if (isGenerated(c)) {
      const pic = clipPicture(c, this.project.settings.width, 1)
      if (!pic) return null
      src = { w: pic.width, h: pic.height }
    } else {
      const a = findAsset(this.project, c.assetId)
      if (!a || a.kind === 'audio') return null
      src = { w: a.width, h: a.height }
    }
    return layerState(this.project, c, src, t)
  }

  /** The canvas pixel colour at a point in project pixels (eyedropper). */
  pick(px: number, py: number): string {
    const k = this.scale
    const d = this.ctx.getImageData(Math.round(px * k), Math.round(py * k), 1, 1).data
    return `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    if (!this.project) return
    if (this.playing) {
      const duration = projectDuration(this.project)
      this.time = this.clockOrigin + ((performance.now() - this.clockStart) / 1000) * this.rate
      if (this.time >= duration || this.time <= 0) {
        this.time = Math.max(0, Math.min(duration, this.time))
        this.pause()
        this.onEnded()
      }
      this.onTime(this.time)
    }
    this.sync()
    if (this.playing || this.dirty) this.draw()
  }

  private srcFor(a: Asset): string {
    const file = a.proxyStatus === 'ready' && a.proxyPath ? a.proxyPath : a.path
    return window.vanta.mediaUrl(file)
  }

  private trackOf(c: Clip): { muted: boolean; hidden: boolean; kind: string } {
    const t = this.project.tracks.find((x) => x.id === c.trackId)
    return { muted: !!t?.muted, hidden: !!t?.hidden, kind: t?.kind ?? 'video' }
  }

  /** How loud speech is at time t (0..1), from voice clips' waveforms — drives music ducking. */
  private voiceLevel(t: number): number {
    let level = 0
    for (const c of this.project.clips) {
      if (c.kind !== 'media' || c.muted || t < c.start || t >= visualEnd(this.project, c)) continue
      const tr = this.trackOf(c)
      if (tr.muted || tr.kind === 'audio') continue
      const a = findAsset(this.project, c.assetId)
      if (!a?.waveform || !a.peaksPerSecond) continue
      const s = sourceTime(c, t)
      const i0 = Math.floor((s - 0.15) * a.peaksPerSecond)
      const i1 = Math.ceil((s + 0.15) * a.peaksPerSecond)
      for (let i = Math.max(0, i0); i < Math.min(a.waveform.length, i1); i++) level = Math.max(level, a.waveform[i])
    }
    return level
  }

  /** Create/seek/play media elements so they match the timeline at the current time. */
  private sync(): void {
    const t = this.time
    const p = this.project
    const now = performance.now()
    const wanted = new Set<string>()
    const forward = this.playing && this.rate > 0
    // Smoothed ducking gain for music tracks.
    const duckTarget = p.audio?.duck && this.playing ? (this.voiceLevel(t) > 0.06 ? 1 - p.audio.duckAmount * 0.85 : 1) : 1
    this.duck += (duckTarget - this.duck) * (duckTarget < this.duck ? 0.35 : 0.06)
    for (const c of p.clips) {
      if (c.kind !== 'media') continue
      const end = visualEnd(p, c)
      const near = c.start - PRELOAD_AHEAD <= t && end > t - 0.1
      if (!near) continue
      const a = findAsset(p, c.assetId)
      if (!a) continue
      wanted.add(c.id)
      let slot = this.slots.get(c.id)
      const src = this.srcFor(a)
      if (slot && slot.src !== src) {
        this.drop(c.id)
        slot = undefined
      }
      if (!slot) slot = this.create(c, a, src)
      slot.lastUsed = now
      const el = slot.el
      if (el instanceof HTMLImageElement) continue
      const active = t >= c.start && t < end
      const target = Math.min(Math.max(0, sourceTime(c, Math.max(t, c.start))), Math.max(0, a.duration - 0.04))
      const tr = this.trackOf(c)
      const gain = tr.muted || c.freeze ? 0 : volumeAt(p, c, t) * (tr.kind === 'audio' ? this.duck : 1)
      if (slot.audio) {
        slot.audio.gain.gain.value = Math.min(4, gain)
        const fx = c.audioFx
        slot.audio.low.gain.value = fx?.eqLow ?? 0
        slot.audio.mid.gain.value = (fx?.eqMid ?? 0) + (fx?.enhance ? 2 : 0)
        slot.audio.high.gain.value = fx?.eqHigh ?? 0
        el.muted = false
        el.volume = 1
      } else {
        el.muted = gain <= 0
        el.volume = Math.min(1, gain)
      }
      el.playbackRate = Math.min(16, c.speed * (forward ? this.rate : 1))
      if (forward && active && !c.freeze) {
        if (el.paused) {
          if (Math.abs(el.currentTime - target) > 0.05) el.currentTime = target
          void el.play().catch(() => undefined)
        } else if (Math.abs(el.currentTime - target) > 0.3 && now - (this.lastSeekAt.get(c.id) ?? 0) > 500) {
          // Drift correction, rate-limited so a slow decoder isn't stuck seeking forever.
          el.currentTime = target
          this.lastSeekAt.set(c.id, now)
        }
      } else {
        if (!el.paused) el.pause()
        if (Math.abs(el.currentTime - target) > 1 / 60 && !(el as HTMLVideoElement).seeking) el.currentTime = target
      }
    }
    for (const id of wanted) this.syncMatte(this.slots.get(id))
    for (const [id, s] of this.slots) if (!wanted.has(id) && now - s.lastUsed > 2000) this.drop(id)
    // Hard cap on decoders.
    if (this.slots.size > MAX_SLOTS) {
      const lru = [...this.slots.values()].filter((s) => !wanted.has(s.clipId)).sort((a, b) => a.lastUsed - b.lastUsed)
      for (const s of lru.slice(0, this.slots.size - MAX_SLOTS)) this.drop(s.clipId)
    }
  }

  /** Keep a clip's matte video on the same frame as its picture. */
  private syncMatte(slot: Slot | undefined): void {
    if (!slot || !(slot.el instanceof HTMLVideoElement)) return
    const c = this.project.clips.find((x) => x.id === slot.clipId)
    const a = findAsset(this.project, slot.assetId)
    const path = c?.background && a?.matte ? a.matte.path : undefined
    if (slot.mattePath !== path) {
      if (slot.matte) {
        slot.matte.removeAttribute('src')
        slot.matte.load()
      }
      slot.matte = undefined
      slot.mattePath = path
      if (path) {
        const m = document.createElement('video')
        m.muted = true
        m.preload = 'auto'
        m.crossOrigin = 'anonymous'
        m.src = window.vanta.mediaUrl(path)
        m.addEventListener('seeked', () => (this.dirty = true))
        m.addEventListener('loadeddata', () => (this.dirty = true))
        slot.matte = m
      }
    }
    const m = slot.matte
    const el = slot.el
    if (!m || m.readyState < 1) return
    m.playbackRate = el.playbackRate
    if (!el.paused) {
      if (m.paused) void m.play().catch(() => undefined)
      if (Math.abs(m.currentTime - el.currentTime) > 0.15) m.currentTime = el.currentTime
    } else {
      if (!m.paused) m.pause()
      if (Math.abs(m.currentTime - el.currentTime) > 1 / 30 && !m.seeking) m.currentTime = el.currentTime
    }
  }

  /** Person over a blurred / coloured / dimmed / transparent background, using the matte video. */
  private applyBackground(c: Clip, slot: Slot, img: CanvasImageSource, w: number, h: number, rectW: number): CanvasImageSource | null {
    const bg = c.background
    const m = slot.matte
    if (!bg || !m || m.readyState < 2 || !m.videoWidth) {
      if (bg && m) this.dirty = true
      return null
    }
    // Matte luminance → alpha, at the matte's own small size.
    const mc = this.matteCanvas
    if (mc.width !== m.videoWidth || mc.height !== m.videoHeight) {
      mc.width = m.videoWidth
      mc.height = m.videoHeight
    }
    const mctx = mc.getContext('2d', { willReadFrequently: true })!
    mctx.drawImage(m, 0, 0)
    const d = mctx.getImageData(0, 0, mc.width, mc.height)
    const px = d.data
    for (let i = 0; i < px.length; i += 4) {
      px[i + 3] = px[i]
      px[i] = px[i + 1] = px[i + 2] = 255
    }
    mctx.putImageData(d, 0, 0)
    const fg = this.fgCanvas
    fg.width = w
    fg.height = h
    const f = fg.getContext('2d')!
    f.drawImage(img, 0, 0, w, h)
    f.globalCompositeOperation = 'destination-in'
    f.drawImage(mc, 0, 0, w, h)
    f.globalCompositeOperation = 'source-over'
    if (bg.mode === 'remove') return fg
    const out = this.bgCanvas
    out.width = w
    out.height = h
    const o = out.getContext('2d')!
    if (bg.mode === 'color') {
      o.fillStyle = bg.color
      o.fillRect(0, 0, w, h)
    } else {
      // Blur is in project pixels (at 1080 width); convert to this picture's pixels.
      const shownPx = w / Math.max(1, rectW)
      o.filter = bg.mode === 'blur' ? `blur(${Math.max(1, (bg.amount * this.project.settings.width) / 1080) * shownPx}px)` : `brightness(${1 - bg.amount * 0.8}) saturate(${1 - bg.amount * 0.6})`
      // Overdraw the edges so the blur doesn't fade to transparent at the frame border.
      const pad = bg.mode === 'blur' ? bg.amount * shownPx * 2 : 0
      o.drawImage(img, -pad, -pad, w + pad * 2, h + pad * 2)
      o.filter = 'none'
    }
    o.drawImage(fg, 0, 0)
    return out
  }

  private create(c: Clip, a: Asset, src: string): Slot {
    let el: MediaEl
    let audio: AudioChain | undefined
    if (a.kind === 'image') {
      el = new Image()
      el.src = src
      el.onload = () => (this.dirty = true)
    } else {
      const m = document.createElement(a.kind === 'audio' ? 'audio' : 'video') as HTMLVideoElement
      m.preload = 'auto'
      m.playsInline = true
      m.crossOrigin = 'anonymous'
      m.src = src
      m.currentTime = c.in
      const mark = (): void => {
        this.dirty = true
      }
      m.addEventListener('seeked', mark)
      m.addEventListener('loadeddata', mark)
      el = m
      if (a.hasAudio) {
        // Web Audio graph: gain above 100%, EQ preview.
        try {
          const ctx = ac()
          const source = ctx.createMediaElementSource(m)
          const low = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 120 })
          const mid = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 1000, Q: 0.9 })
          const high = new BiquadFilterNode(ctx, { type: 'highshelf', frequency: 6000 })
          const gain = new GainNode(ctx, { gain: 1 })
          source.connect(low).connect(mid).connect(high).connect(gain).connect(ctx.destination)
          audio = { source, low, mid, high, gain }
        } catch {
          audio = undefined
        }
      }
    }
    const slot: Slot = { clipId: c.id, assetId: a.id, src, el, lastUsed: performance.now(), audio }
    this.slots.set(c.id, slot)
    return slot
  }

  private release(s: Slot): void {
    if (s.matte) {
      s.matte.pause()
      s.matte.removeAttribute('src')
      s.matte.load()
    }
    if (s.audio) {
      try {
        s.audio.source.disconnect()
        s.audio.gain.disconnect()
      } catch {
        /* already gone */
      }
    }
    if (s.el instanceof HTMLImageElement) return
    s.el.pause()
    s.el.removeAttribute('src')
    s.el.load()
  }

  private drop(id: string): void {
    const s = this.slots.get(id)
    if (!s) return
    this.release(s)
    this.slots.delete(id)
  }

  private draw(): void {
    this.dirty = false
    const ctx = this.ctx
    const p = this.project
    const W = this.canvas.width
    const H = this.canvas.height
    const k = W / p.settings.width
    ctx.save()
    ctx.fillStyle = p.settings.background
    ctx.fillRect(0, 0, W, H)
    const t = this.time
    for (const l of visualLayers(p)) {
      if (t < l.start || t >= l.end) continue
      const c = l.clip
      if (l.kind === 'dip') {
        const d = dipAt(p, c, t)
        if (!d) continue
        ctx.save()
        ctx.globalAlpha = d.alpha
        ctx.fillStyle = d.color
        ctx.fillRect(0, 0, W, H)
        ctx.restore()
      } else if (l.kind === 'adjustment') this.drawAdjustment(c, t)
      else if (l.kind === 'generated') {
        const pic = clipPicture(c, p.settings.width, Math.min(2, maxScale(c) * Math.max(1, k * 1.5)))
        if (!pic) continue
        const st = layerState(p, c, { w: pic.width, h: pic.height }, t)
        this.drawPicture(pic.canvas, pic.canvas.width, pic.canvas.height, st, k, c.blend)
      } else this.drawMedia(c, k, t)
    }
    this.drawCaptions(k, t)
    ctx.restore()
  }

  private drawAdjustment(c: Clip, t: number): void {
    const ctx = this.ctx
    const W = this.canvas.width
    const H = this.canvas.height
    const fx = glfx()
    const opacity = layerState(this.project, c, { w: this.project.settings.width, h: this.project.settings.height }, t).opacity
    if (fx && needsFx(c)) {
      const out = fx.process(this.canvas, W, H, c)
      ctx.save()
      ctx.globalAlpha = opacity
      ctx.drawImage(out, 0, 0, W, H)
      ctx.restore()
    }
    if (c.blur) {
      const s = this.scratch
      s.width = W
      s.height = H
      const sc = s.getContext('2d')!
      sc.drawImage(this.canvas, 0, 0)
      ctx.save()
      ctx.globalAlpha = opacity
      ctx.filter = `blur(${((c.blur * this.project.settings.width) / 1080) * (W / this.project.settings.width)}px)`
      ctx.drawImage(s, 0, 0)
      ctx.restore()
    }
  }

  private drawMedia(c: Clip, k: number, t: number): void {
    const slot = this.slots.get(c.id)
    const a = findAsset(this.project, c.assetId)
    if (!slot || !a || a.kind === 'audio') return
    const el = slot.el
    if (el instanceof HTMLVideoElement && el.readyState < 2) {
      this.dirty = true
      return
    }
    if (el instanceof HTMLImageElement && (!el.complete || !el.naturalWidth)) return
    if (!(el instanceof HTMLVideoElement) && !(el instanceof HTMLImageElement)) return
    const iw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth
    const ih = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight
    if (!iw || !ih) return
    const st = layerState(this.project, c, { w: a.width, h: a.height }, t)
    let img: CanvasImageSource = el as HTMLVideoElement
    let w = iw
    let h = ih
    const fx = needsFx(c) ? glfx() : null
    if (fx) {
      // Work at the displayed size (never above the source) to keep old GPUs fast.
      const shown = Math.min(1, (st.rect.w * k * 1.25) / iw)
      w = Math.max(2, Math.round(iw * shown))
      h = Math.max(2, Math.round(ih * shown))
      img = fx.process(el as HTMLVideoElement, iw, ih, c, w, h)
    }
    if (c.mask) {
      const s = this.scratch
      s.width = w
      s.height = h
      const sc = s.getContext('2d')!
      sc.globalCompositeOperation = 'copy'
      sc.drawImage(img, 0, 0, w, h)
      sc.globalCompositeOperation = 'destination-in'
      const ms = Math.min(1, 512 / Math.max(w, h))
      sc.drawImage(maskAlpha(c.mask, w * ms, h * ms), 0, 0, w, h)
      img = s
    }
    if (c.background) {
      const out = this.applyBackground(c, slot, img, w, h, st.rect.w)
      if (out) img = out
    }
    this.drawPicture(img, w, h, st, k, c.blend)
  }

  /** Draw a picture with the layer's crop, flip, rotation, opacity, blur and blend mode. */
  private drawPicture(img: CanvasImageSource, iw: number, ih: number, st: LayerState, k: number, blend?: BlendMode): void {
    if (st.opacity <= 0.001) return
    const v = visibleRect(st)
    if (v.w <= 0.5 || v.h <= 0.5) return
    const ctx = this.ctx
    ctx.save()
    ctx.globalAlpha = st.opacity
    if (blend && blend !== 'normal') ctx.globalCompositeOperation = COMPOSITE[blend]
    if (st.blur > 0.3) ctx.filter = `blur(${(st.blur * k).toFixed(2)}px)`
    const cx = (v.x + v.w / 2) * k
    const cy = (v.y + v.h / 2) * k
    ctx.translate(cx, cy)
    if (st.rotation) ctx.rotate((st.rotation * Math.PI) / 180)
    if (st.flipH || st.flipV) ctx.scale(st.flipH ? -1 : 1, st.flipV ? -1 : 1)
    // ffmpeg flips before cropping, so a flipped crop takes the mirrored side of the source.
    const sx = (st.flipH ? st.crop.r : st.crop.l) * iw
    const sy = (st.flipV ? st.crop.b : st.crop.t) * ih
    const sw = Math.max(1, iw * (1 - st.crop.l - st.crop.r))
    const sh = Math.max(1, ih * (1 - st.crop.t - st.crop.b))
    ctx.drawImage(img, sx, sy, sw, sh, (-v.w / 2) * k, (-v.h / 2) * k, v.w * k, v.h * k)
    ctx.restore()
  }

  private drawCaptions(k: number, t: number): void {
    const f = this.captions.find((x) => t >= x.start && t < x.end)
    if (!f) return
    const s = this.project.captions
    const ctx = this.ctx
    const pw = this.project.settings.width
    const scale = (pw / 1080) * k
    const sizeMul = s.preset === 'clean' ? 0.8 : s.preset === 'minimal' ? 0.7 : 1
    const size = s.size * sizeMul * scale
    ctx.save()
    ctx.font = `${s.preset === 'minimal' ? 600 : 900} ${size}px "${s.font}", Inter, sans-serif`
    ctx.textBaseline = 'middle'
    const space = ctx.measureText(' ').width
    const widths = f.words.map((w) => ctx.measureText(w.text).width * (w.active && s.preset === 'bold-pop' ? 1.12 : 1))
    // Wrap to 86% of the frame width.
    const maxW = pw * k * 0.86
    const lines: number[][] = [[]]
    let lw = 0
    widths.forEach((w, i) => {
      if (lw > 0 && lw + space + w > maxW) {
        lines.push([])
        lw = 0
      }
      lines[lines.length - 1].push(i)
      lw += (lw > 0 ? space : 0) + w
    })
    const cy = this.project.settings.height * s.position * k
    const lh = size * 1.2
    lines.forEach((idxs, li) => {
      const total = idxs.reduce((acc, i, j) => acc + widths[i] + (j ? space : 0), 0)
      let x = (pw * k - total) / 2
      const y = cy + (li - (lines.length - 1) / 2) * lh
      if (s.preset === 'clean') {
        ctx.fillStyle = 'rgba(0,0,0,0.75)'
        ctx.fillRect(x - 16 * scale, y - size * 0.62, total + 32 * scale, size * 1.24)
      }
      for (const i of idxs) {
        const w = f.words[i]
        const color = (s.preset === 'bold-pop' && w.active) || (s.preset === 'karaoke' && w.spoken) ? s.highlight : w.color ?? s.color
        ctx.save()
        ctx.translate(x + widths[i] / 2, y)
        if (s.preset === 'bold-pop' && w.active) ctx.scale(1.12, 1.12)
        ctx.textAlign = 'center'
        if (s.preset === 'minimal') {
          ctx.shadowColor = 'rgba(0,0,0,0.7)'
          ctx.shadowBlur = 6 * scale
          ctx.shadowOffsetY = 3 * scale
        } else if (s.preset !== 'clean') {
          ctx.lineJoin = 'round'
          ctx.lineWidth = 12 * scale
          ctx.strokeStyle = s.stroke
          ctx.strokeText(w.text, 0, 0)
        }
        ctx.fillStyle = color
        ctx.fillText(w.text, 0, 0)
        ctx.restore()
        x += widths[i] + space
      }
    })
    ctx.restore()
  }
}
