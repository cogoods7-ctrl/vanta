// The animation evaluator: where every visual layer is, and how it looks, at a given time.
//
// Keyframes, transitions, text animations, fades, crop and auto-reframe all resolve here into
// one LayerState. The live preview draws that state on a canvas each frame, and the exporter
// samples it frame by frame into ffmpeg commands, so both always agree.
import {
  type AnimProp,
  type Asset,
  type Clip,
  type ClipAnim,
  type Crop,
  type Easing,
  type Keyframe,
  type Project,
  type Track,
  clipDuration,
  clipEnd,
  clipRect,
  findAsset,
  isGenerated
} from './model'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface LayerState {
  /** The whole (uncropped) source placed on the canvas, canvas pixels. */
  rect: Rect
  /** Degrees, around the centre of the visible (cropped) area. */
  rotation: number
  opacity: number
  /** Fractions removed from each side of the source. */
  crop: Crop
  /** Gaussian blur radius in canvas pixels. */
  blur: number
  flipH: boolean
  flipV: boolean
}

export const NO_CROP: Crop = { l: 0, t: 0, r: 0, b: 0 }
const FRAME = 1 / 60

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))
const clamp01 = (v: number): number => clamp(v, 0, 1)

// ---------- easing ----------

export function ease(e: Easing | undefined, k: number): number {
  k = clamp01(k)
  switch (e) {
    case 'ease-in': return k * k * k
    case 'ease-out': return 1 - (1 - k) ** 3
    case 'ease-in-out': return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2
    case 'hold': return k >= 1 ? 1 : 0
    default: return k
  }
}
const easeOut = (k: number): number => ease('ease-out', k)
const easeInOut = (k: number): number => ease('ease-in-out', k)
const backOut = (k: number): number => {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * (k - 1) ** 3 + c1 * (k - 1) ** 2
}
const bounceOut = (k: number): number => {
  const n = 7.5625
  const d = 2.75
  if (k < 1 / d) return n * k * k
  if (k < 2 / d) return n * (k -= 1.5 / d) * k + 0.75
  if (k < 2.5 / d) return n * (k -= 2.25 / d) * k + 0.9375
  return n * (k -= 2.625 / d) * k + 0.984375
}
const elasticOut = (k: number): number =>
  k <= 0 ? 0 : k >= 1 ? 1 : 2 ** (-10 * k) * Math.sin((k * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1
const expoInOut = (k: number): number =>
  k <= 0 ? 0 : k >= 1 ? 1 : k < 0.5 ? 2 ** (20 * k - 10) / 2 : (2 - 2 ** (-20 * k + 10)) / 2

// ---------- keyframes ----------

/** Value of a keyframed property at clip-local time `t` (seconds from clip start). */
export function evalKeys(keys: Keyframe[] | undefined, t: number, fallback: number): number {
  if (!keys?.length) return fallback
  if (t <= keys[0].t) return keys[0].v
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i]
    if (t <= b.t) {
      const a = keys[i - 1]
      const k = (t - a.t) / Math.max(1e-6, b.t - a.t)
      return a.v + (b.v - a.v) * ease(a.ease, k)
    }
  }
  return keys[keys.length - 1].v
}

export function hasKeys(c: Clip, prop?: AnimProp): boolean {
  if (!c.keyframes) return false
  if (prop) return (c.keyframes[prop]?.length ?? 0) > 0
  return Object.values(c.keyframes).some((k) => (k?.length ?? 0) > 0)
}

/** Insert or replace a keyframe; keeps the list sorted. Returns a new list. */
export function setKey(keys: Keyframe[] | undefined, t: number, v: number, ease?: Easing): Keyframe[] {
  const out = (keys ?? []).filter((k) => Math.abs(k.t - t) > 1 / 120)
  const prev = (keys ?? []).find((k) => Math.abs(k.t - t) <= 1 / 120)
  out.push({ t, v, ease: ease ?? prev?.ease ?? 'ease-in-out' })
  return out.sort((a, b) => a.t - b.t)
}

/** Keyframes after a clip is cut: shift by `dt` (seconds removed from the clip's front). */
export function shiftKeys(c: Clip, dt: number): Clip['keyframes'] {
  if (!c.keyframes) return undefined
  const out: Clip['keyframes'] = {}
  for (const [prop, keys] of Object.entries(c.keyframes) as [AnimProp, Keyframe[]][]) {
    if (keys?.length) out[prop] = keys.map((k) => ({ ...k, t: k.t - dt }))
  }
  return out
}

// ---------- neighbours and transitions ----------

interface Neighbours {
  prev?: Clip
  next?: Clip
}
const neighbourCache = new WeakMap<Project, Map<string, Neighbours>>()

function neighbours(p: Project): Map<string, Neighbours> {
  let m = neighbourCache.get(p)
  if (m) return m
  m = new Map()
  const byTrack = new Map<string, Clip[]>()
  for (const c of p.clips) {
    if (!byTrack.has(c.trackId)) byTrack.set(c.trackId, [])
    byTrack.get(c.trackId)!.push(c)
  }
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.start - b.start)
    for (let i = 0; i < list.length; i++) {
      const c = list[i]
      const n: Neighbours = m.get(c.id) ?? {}
      const nx = list[i + 1]
      if (nx && Math.abs(nx.start - clipEnd(c)) < 0.02) {
        n.next = nx
        const nn: Neighbours = m.get(nx.id) ?? {}
        nn.prev = c
        m.set(nx.id, nn)
      }
      m.set(c.id, n)
    }
  }
  neighbourCache.set(p, m)
  return m
}

export const prevClip = (p: Project, c: Clip): Clip | undefined => neighbours(p).get(c.id)?.prev
export const nextClip = (p: Project, c: Clip): Clip | undefined => neighbours(p).get(c.id)?.next

/** Effective length of the transition into `c` (0 if none or no clip to transition from). */
export function transitionIn(p: Project, c: Clip): number {
  if (!c.transition || !prevClip(p, c)) return 0
  const prev = prevClip(p, c)!
  return clamp(c.transition.duration, 0, Math.min(clipDuration(c), clipDuration(prev)))
}

/** Seconds a clip keeps showing after its end, underneath the next clip's transition. */
export function tailOf(p: Project, c: Clip): number {
  const n = nextClip(p, c)
  return n ? transitionIn(p, n) : 0
}

export const visualEnd = (p: Project, c: Clip): number => clipEnd(c) + tailOf(p, c)

/** Source time shown at timeline time `t` (continues past `out` during a transition tail). */
export function sourceTime(c: Clip, t: number): number {
  if (c.freeze) return c.in
  return c.in + (t - c.start) * c.speed
}

const DIP_COLOR = { 'dip-black': '#000000', 'dip-white': '#ffffff' } as const

/** Colour plane drawn over a dip transition. */
export function dipAt(p: Project, c: Clip, t: number): { color: string; alpha: number } | null {
  const tr = c.transition
  if (!tr || (tr.type !== 'dip-black' && tr.type !== 'dip-white')) return null
  const d = transitionIn(p, c)
  if (d <= 0 || t < c.start || t > c.start + d) return null
  const u = (t - c.start) / d
  return { color: DIP_COLOR[tr.type], alpha: clamp01(u < 0.5 ? u * 2 : (1 - u) * 2) }
}

interface Mods {
  dx: number
  dy: number
  scale: number
  opacity: number
  blur: number
  volume: number
  crop: Crop
}
const noMods = (): Mods => ({ dx: 0, dy: 0, scale: 1, opacity: 1, blur: 0, volume: 1, crop: { ...NO_CROP } })

const MAX_BLUR = 40

/** How a transition changes the incoming (`role: 'in'`) or outgoing clip at progress u. */
function transitionMods(type: string, u: number, role: 'in' | 'out', m: Mods): void {
  const dir = (s: string): [number, number] =>
    s.endsWith('left') ? [1, 0] : s.endsWith('right') ? [-1, 0] : s.endsWith('up') ? [0, 1] : [0, -1]
  const e = easeInOut(u)
  if (role === 'in') m.volume *= u
  else m.volume *= 1 - u
  if (type === 'crossfade') {
    if (role === 'in') m.opacity *= u
  } else if (type === 'dip-black' || type === 'dip-white') {
    if (role === 'in') m.opacity *= u < 0.5 ? 0 : 1
  } else if (type.startsWith('slide-')) {
    if (role === 'in') {
      const [x, y] = dir(type)
      m.dx += x * (1 - e)
      m.dy += y * (1 - e)
    }
  } else if (type.startsWith('push-') || type.startsWith('whip-')) {
    const k = type.startsWith('whip-') ? expoInOut(u) : e
    const [x, y] = dir(type)
    if (role === 'in') {
      m.dx += x * (1 - k)
      m.dy += y * (1 - k)
    } else {
      m.dx -= x * k
      m.dy -= y * k
    }
    if (type.startsWith('whip-')) m.blur += Math.sin(Math.PI * u) * MAX_BLUR * 1.5
  } else if (type === 'zoom-in') {
    if (role === 'out') {
      m.scale *= 1 + e * 0.6
      m.opacity *= 1 - u
    }
  } else if (type === 'zoom-out') {
    if (role === 'in') {
      m.scale *= 1 + (1 - e) * 0.6
      m.opacity *= u
    }
  } else if (type.startsWith('wipe-')) {
    if (role === 'in') {
      const k = 1 - u
      if (type === 'wipe-left') m.crop.l = k
      else if (type === 'wipe-right') m.crop.r = k
      else if (type === 'wipe-up') m.crop.t = k
      else m.crop.b = k
    }
  } else if (type === 'blur') {
    if (role === 'in') {
      m.opacity *= u
      m.blur += (1 - u) * MAX_BLUR
    } else m.blur += u * MAX_BLUR
  }
}

/** Text / overlay entrance and exit animations; k = 0 (hidden) .. 1 (settled). */
function animMods(a: ClipAnim, k: number, m: Mods, exit: boolean): void {
  const e = easeOut(k)
  switch (a.type) {
    case 'fade':
      m.opacity *= k
      break
    case 'pop':
      m.scale *= 0.5 + 0.5 * backOut(k)
      m.opacity *= clamp01(k * 3)
      break
    case 'slide-up':
      m.dy += (exit ? -1 : 1) * (1 - e) * 0.12
      m.opacity *= k
      break
    case 'slide-down':
      m.dy -= (exit ? -1 : 1) * (1 - e) * 0.12
      m.opacity *= k
      break
    case 'slide-left':
      m.dx += (exit ? -1 : 1) * (1 - e) * 0.25
      m.opacity *= k
      break
    case 'slide-right':
      m.dx -= (exit ? -1 : 1) * (1 - e) * 0.25
      m.opacity *= k
      break
    case 'zoom':
      m.scale *= 1 + (1 - e) * 0.5
      m.opacity *= k
      break
    case 'typewriter':
      if (exit) m.crop.l = Math.max(m.crop.l, 1 - k)
      else m.crop.r = Math.max(m.crop.r, 1 - k)
      break
    case 'bounce':
      m.scale *= Math.max(0.001, elasticOut(k))
      break
    case 'drop':
      m.dy -= (1 - bounceOut(k)) * 0.25
      m.opacity *= clamp01(k * 4)
      break
    case 'blur':
      m.blur += (1 - k) * 30
      m.opacity *= k
      break
  }
}

function clipMods(p: Project, c: Clip, t: number): Mods {
  const m = noMods()
  const end = clipEnd(c)
  // Fades.
  let f = 1
  if (c.fadeIn > 0) f = Math.min(f, (t - c.start) / c.fadeIn)
  if (c.fadeOut > 0) f = Math.min(f, (end - t) / c.fadeOut)
  f = clamp01(f)
  m.opacity *= f
  m.volume *= f
  // Entrance / exit animations.
  if (c.animIn && c.animIn.type !== 'none' && c.animIn.duration > 0) {
    const k = (t - c.start) / c.animIn.duration
    if (k < 1) animMods(c.animIn, clamp01(k), m, false)
  }
  if (c.animOut && c.animOut.type !== 'none' && c.animOut.duration > 0) {
    const k = (end - t) / c.animOut.duration
    if (k < 1) animMods(c.animOut, clamp01(k), m, true)
  }
  // Transition into this clip.
  const din = transitionIn(p, c)
  if (din > 0 && t < c.start + din) transitionMods(c.transition!.type, clamp01((t - c.start) / din), 'in', m)
  // Transition out (we are the clip underneath the next clip's transition).
  const nx = nextClip(p, c)
  const dout = nx ? transitionIn(p, nx) : 0
  if (dout > 0 && t >= end) transitionMods(nx!.transition!.type, clamp01((t - end) / dout), 'out', m)
  return m
}

/** Size of the layer's source in project pixels (media: native size; text/shape: drawn size). */
export interface SourceSize {
  w: number
  h: number
}

/** Subject position (0..1 of the source frame) from an asset's face track. */
export function trackAt(asset: Asset | undefined, s: number): { cx: number; cy: number } {
  const samples = asset?.faceTrack?.samples
  if (!samples?.length) return { cx: 0.5, cy: 0.5 }
  if (s <= samples[0].t) return { cx: samples[0].cx, cy: samples[0].cy }
  for (let i = 1; i < samples.length; i++) {
    const b = samples[i]
    if (s <= b.t) {
      const a = samples[i - 1]
      const k = (s - a.t) / Math.max(1e-6, b.t - a.t)
      return { cx: a.cx + (b.cx - a.cx) * k, cy: a.cy + (b.cy - a.cy) * k }
    }
  }
  const l = samples[samples.length - 1]
  return { cx: l.cx, cy: l.cy }
}

/** Where and how a visual clip is drawn at timeline time t. */
export function layerState(p: Project, c: Clip, src: SourceSize, t: number, depth = 0): LayerState {
  const { width: W, height: H } = p.settings
  const local = t - c.start
  const k = c.keyframes
  const m = clipMods(p, c, t)
  let x = evalKeys(k?.x, local, c.transform.x)
  let y = evalKeys(k?.y, local, c.transform.y)
  const scale = evalKeys(k?.scale, local, c.transform.scale) * m.scale
  const rotation = evalKeys(k?.rotation, local, c.transform.rotation)
  const opacity = clamp01(evalKeys(k?.opacity, local, c.opacity ?? 1) * m.opacity)
  // Pinned to a tracked subject in another clip.
  if (c.follow && depth < 2) {
    const target = p.clips.find((o) => o.id === c.follow!.clipId)
    const ta = findAsset(p, target?.assetId)
    if (target && ta && t >= target.start && t < clipEnd(target)) {
      const ts = layerState(p, target, { w: ta.width, h: ta.height }, t, depth + 1)
      const f = trackAt(ta, sourceTime(target, t))
      x = (ts.rect.x + f.cx * ts.rect.w) / W - 0.5 + c.follow.dx
      y = (ts.rect.y + f.cy * ts.rect.h) / H - 0.5 + c.follow.dy
    }
  }
  const asset = findAsset(p, c.assetId)
  const focusX = c.reframe && asset ? trackAt(asset, sourceTime(c, t)).cx : 0.5
  const placed = { ...c, transform: { x: x + m.dx, y: y + m.dy, scale, rotation } }
  const rect = clipRect(placed, src.w, src.h, W, H, focusX)
  const base = c.crop ?? NO_CROP
  // Animated crop (wipes, typewriter) eats into the part left by the clip's own crop.
  const vw = 1 - base.l - base.r
  const vh = 1 - base.t - base.b
  const crop: Crop = {
    l: base.l + m.crop.l * vw,
    r: base.r + m.crop.r * vw,
    t: base.t + m.crop.t * vh,
    b: base.b + m.crop.b * vh
  }
  const blur = ((c.blur ?? 0) * W) / 1080 + (m.blur * W) / 1080
  return { rect, rotation, opacity, crop, blur, flipH: !!c.flipH, flipV: !!c.flipV }
}

/** Audio gain of a clip at time t (keyframes, fades and transitions). */
export function volumeAt(p: Project, c: Clip, t: number): number {
  if (c.muted) return 0
  const v = evalKeys(c.keyframes?.volume, t - c.start, c.volume)
  return Math.max(0, v * clipMods(p, c, t).volume)
}

/** The visible part of the layer (after crop), canvas pixels. */
export function visibleRect(s: LayerState): Rect {
  const { rect: r, crop } = s
  return { x: r.x + crop.l * r.w, y: r.y + crop.t * r.h, w: r.w * (1 - crop.l - crop.r), h: r.h * (1 - crop.t - crop.b) }
}

// ---------- layer lists ----------

export interface VisualLayer {
  clip: Clip
  track: Track
  asset?: Asset
  start: number
  end: number
  kind: 'media' | 'generated' | 'adjustment' | 'dip'
}

const layerCache = new WeakMap<Project, VisualLayer[]>()

/** Everything drawn on the canvas, back to front. */
export function visualLayers(p: Project): VisualLayer[] {
  const cached = layerCache.get(p)
  if (cached) return cached
  const out: VisualLayer[] = []
  for (const track of [...p.tracks].reverse()) {
    if (track.hidden || track.kind === 'audio') continue
    const clips = p.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start)
    for (const c of clips) {
      if (c.kind === 'media') {
        const asset = findAsset(p, c.assetId)
        if (!asset || asset.kind === 'audio') continue
        out.push({ clip: c, track, asset, start: c.start, end: visualEnd(p, c), kind: 'media' })
      } else if (c.kind === 'adjustment') {
        out.push({ clip: c, track, start: c.start, end: clipEnd(c), kind: 'adjustment' })
      } else if (isGenerated(c)) {
        out.push({ clip: c, track, start: c.start, end: visualEnd(p, c), kind: 'generated' })
      }
      const d = transitionIn(p, c)
      if (d > 0 && (c.transition?.type === 'dip-black' || c.transition?.type === 'dip-white'))
        out.push({ clip: c, track, start: c.start, end: c.start + d, kind: 'dip' })
    }
  }
  layerCache.set(p, out)
  return out
}

/** True when a layer's geometry/opacity/blur changes over [a, b] (so export must animate it). */
export function isAnimated(p: Project, c: Clip): boolean {
  return (
    hasKeys(c) ||
    !!c.reframe ||
    !!c.follow ||
    c.fadeIn > 0 ||
    c.fadeOut > 0 ||
    (!!c.animIn && c.animIn.type !== 'none') ||
    (!!c.animOut && c.animOut.type !== 'none') ||
    transitionIn(p, c) > 0 ||
    tailOf(p, c) > 0
  )
}

export { FRAME }
