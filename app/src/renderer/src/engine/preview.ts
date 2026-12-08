// Real-time preview: composites the timeline onto a <canvas> using pooled <video>/<audio>/<img>
// elements. Elements are created only for clips near the playhead and released afterwards, so
// long timelines don't exhaust memory on an 8 GB machine.
import { type CaptionFrame, projectCaptionFrames } from '@shared/captions'
import { type Asset, type Clip, type Project, clipEnd, clipRect, findAsset, projectDuration } from '@shared/model'
import { focusAt } from '@shared/render'

type MediaEl = HTMLVideoElement | HTMLAudioElement | HTMLImageElement

interface Slot {
  clipId: string
  assetId: string
  src: string
  el: MediaEl
  lastUsed: number
}

const PRELOAD_AHEAD = 1.5
const MAX_SLOTS = 8

export class PreviewEngine {
  private ctx: CanvasRenderingContext2D
  private slots = new Map<string, Slot>()
  private project!: Project
  private captions: CaptionFrame[] = []
  private time = 0
  private playing = false
  private raf = 0
  private clockStart = 0
  private clockOrigin = 0
  private dirty = true
  private lastSeekAt = new Map<string, number>()
  onTime: (t: number) => void = () => undefined
  onEnded: () => void = () => undefined

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })!
    this.raf = requestAnimationFrame(this.loop)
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

  resize(): void {
    if (!this.project) return
    const rect = this.canvas.getBoundingClientRect()
    // Render at display size (capped) — full 1080x1920 compositing is too slow on Intel Iris graphics.
    const scale = Math.min(1, (rect.height || 640) / this.project.settings.height) * Math.min(window.devicePixelRatio, 1.5)
    this.canvas.width = Math.round(this.project.settings.width * scale)
    this.canvas.height = Math.round(this.project.settings.height * scale)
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

  play(): void {
    if (this.playing) return
    if (this.time >= projectDuration(this.project) - 0.05) this.time = 0
    this.playing = true
    this.clockOrigin = this.time
    this.clockStart = performance.now()
  }

  pause(): void {
    this.playing = false
    for (const s of this.slots.values()) if (!(s.el instanceof HTMLImageElement)) s.el.pause()
    this.dirty = true
  }

  /** Called when an asset gets a proxy so playback switches to the lighter file. */
  invalidateAsset(id: string): void {
    for (const s of [...this.slots.values()]) if (s.assetId === id) this.drop(s.clipId)
    this.dirty = true
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    if (!this.project) return
    if (this.playing) {
      const duration = projectDuration(this.project)
      this.time = this.clockOrigin + (performance.now() - this.clockStart) / 1000
      if (this.time >= duration) {
        this.time = duration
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

  private visibleTracks(): Set<string> {
    return new Set(this.project.tracks.filter((t) => !t.hidden).map((t) => t.id))
  }

  private audibleTrack(trackId: string): boolean {
    return !this.project.tracks.find((t) => t.id === trackId)?.muted
  }

  /** Create/seek/play media elements so they match the timeline at the current time. */
  private sync(): void {
    const t = this.time
    const now = performance.now()
    const wanted = new Set<string>()
    for (const c of this.project.clips) {
      if (c.kind !== 'media') continue
      const near = c.start - PRELOAD_AHEAD <= t && clipEnd(c) > t - 0.1
      if (!near) continue
      const a = findAsset(this.project, c.assetId)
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
      const active = t >= c.start && t < clipEnd(c)
      const target = c.in + (Math.max(t, c.start) - c.start) * c.speed
      el.playbackRate = c.speed
      el.muted = c.muted || !this.audibleTrack(c.trackId)
      el.volume = Math.min(1, c.volume * this.fadeAt(c, t))
      if (this.playing && active) {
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
    for (const [id, s] of this.slots) if (!wanted.has(id) && now - s.lastUsed > 2000) this.drop(id)
    // Hard cap on decoders.
    if (this.slots.size > MAX_SLOTS) {
      const lru = [...this.slots.values()].filter((s) => !wanted.has(s.clipId)).sort((a, b) => a.lastUsed - b.lastUsed)
      for (const s of lru.slice(0, this.slots.size - MAX_SLOTS)) this.drop(s.clipId)
    }
  }

  private create(c: Clip, a: Asset, src: string): Slot {
    let el: MediaEl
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
    }
    const slot: Slot = { clipId: c.id, assetId: a.id, src, el, lastUsed: performance.now() }
    this.slots.set(c.id, slot)
    return slot
  }

  private release(s: Slot): void {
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

  private fadeAt(c: Clip, t: number): number {
    let k = 1
    if (c.fadeIn > 0) k = Math.min(k, (t - c.start) / c.fadeIn)
    if (c.fadeOut > 0) k = Math.min(k, (clipEnd(c) - t) / c.fadeOut)
    return Math.max(0, Math.min(1, k))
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
    const visible = this.visibleTracks()
    const t = this.time
    for (const track of [...p.tracks].reverse()) {
      if (!visible.has(track.id) || track.kind === 'audio') continue
      for (const c of p.clips) {
        if (c.trackId !== track.id || t < c.start || t >= clipEnd(c)) continue
        if (c.kind === 'text') this.drawText(c, k, t)
        else this.drawMedia(c, k, t)
      }
    }
    this.drawCaptions(k, t)
    ctx.restore()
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
    if (el instanceof HTMLImageElement && !el.complete) return
    const src = c.in + (t - c.start) * c.speed
    const r = clipRect(c, a.width, a.height, this.project.settings.width, this.project.settings.height, c.reframe ? focusAt(a, src) : 0.5)
    const ctx = this.ctx
    ctx.save()
    ctx.globalAlpha = this.fadeAt(c, t)
    const { brightness, contrast, saturation } = c.filters
    // CSS filters approximate ffmpeg's eq (brightness is additive there, multiplicative here).
    if (brightness !== 0 || contrast !== 1 || saturation !== 1)
      ctx.filter = `brightness(${(1 + brightness).toFixed(3)}) contrast(${contrast.toFixed(3)}) saturate(${saturation.toFixed(3)})`
    if (c.transform.rotation) {
      const cx = (r.x + r.w / 2) * k
      const cy = (r.y + r.h / 2) * k
      ctx.translate(cx, cy)
      ctx.rotate((c.transform.rotation * Math.PI) / 180)
      ctx.translate(-cx, -cy)
    }
    ctx.drawImage(el as HTMLVideoElement | HTMLImageElement, r.x * k, r.y * k, r.w * k, r.h * k)
    ctx.restore()
  }

  private drawText(c: Clip, k: number, t: number): void {
    const st = c.text!.style
    const ctx = this.ctx
    const p = this.project
    const size = st.size * (p.settings.width / 1080) * c.transform.scale * k
    const x = (p.settings.width / 2 + c.transform.x * p.settings.width) * k
    const y = (p.settings.height / 2 + c.transform.y * p.settings.height) * k
    ctx.save()
    ctx.globalAlpha = this.fadeAt(c, t)
    ctx.translate(x, y)
    if (c.transform.rotation) ctx.rotate((c.transform.rotation * Math.PI) / 180)
    ctx.font = `${st.bold ? 800 : 500} ${size}px "${st.font}", Inter, sans-serif`
    ctx.textAlign = st.align
    ctx.textBaseline = 'middle'
    const lines = c.text!.content.split('\n')
    const lh = size * 1.15
    lines.forEach((line, i) => {
      const ly = (i - (lines.length - 1) / 2) * lh
      if (st.background) {
        const w = ctx.measureText(line).width
        const pad = 14 * (p.settings.width / 1080) * k
        const bx = st.align === 'center' ? -w / 2 : st.align === 'right' ? -w : 0
        ctx.fillStyle = st.background
        ctx.fillRect(bx - pad, ly - size / 2 - pad / 2, w + pad * 2, size + pad)
      } else if (st.strokeWidth > 0) {
        ctx.lineJoin = 'round'
        ctx.lineWidth = st.strokeWidth * 2 * (p.settings.width / 1080) * k
        ctx.strokeStyle = st.stroke
        ctx.strokeText(line, 0, ly)
      }
      ctx.fillStyle = st.color
      ctx.fillText(line, 0, ly)
    })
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
        const color = (s.preset === 'bold-pop' && w.active) || (s.preset === 'karaoke' && w.spoken) ? s.highlight : s.color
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
