// Vanta project model. Pure data, shared by the main process (export) and the renderer (editing).
// All times are in seconds. "Source time" is a position inside a media file;
// "timeline time" is a position in the edited project.

export type AssetKind = 'video' | 'audio' | 'image'
export type TrackKind = 'video' | 'audio' | 'text'
export type FitMode = 'fill' | 'fit'

export interface Word {
  /** Source-time start/end inside the asset. */
  start: number
  end: number
  text: string
  /** Marked as a filler word ("um", "uh", "like"...). */
  filler?: boolean
}

export interface Transcript {
  language: string
  model: string
  words: Word[]
}

export interface ThumbStrip {
  /** Absolute path of a horizontal sprite sheet. */
  path: string
  count: number
  /** Seconds between frames. */
  interval: number
  tileWidth: number
  tileHeight: number
}

/** Smoothed horizontal/vertical subject centre over source time, 0..1 of frame size. */
export interface FaceTrack {
  samples: { t: number; cx: number; cy: number }[]
}

export interface SceneFrame {
  t: number
  /** CLIP image embedding (normalised). */
  embedding: number[]
  tags?: string[]
}

export interface Asset {
  id: string
  path: string
  name: string
  kind: AssetKind
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  videoCodec?: string
  size: number
  rotation?: number
  proxyPath?: string
  proxyStatus?: 'none' | 'pending' | 'ready' | 'failed'
  thumbs?: ThumbStrip
  /** Audio peaks, 0..1, `peaksPerSecond` values per second. */
  waveform?: number[]
  peaksPerSecond?: number
  transcript?: Transcript
  /** English translation of the speech (Whisper translate), for captions. */
  translation?: Transcript
  faceTrack?: FaceTrack
  scenes?: SceneFrame[]
  /** Person matte (white = person) as a grey video covering the whole asset. */
  matte?: { path: string; fps: number; width: number; height: number }
  /** Beat times in source seconds (music). */
  beats?: number[]
  bpm?: number
  /** Generated from another asset (reversed / stabilised copy). */
  derivedFrom?: { assetId: string; kind: 'reverse' | 'stabilize'; in: number; out: number }
}

export interface Transform {
  /** Offset of clip centre from canvas centre, as a fraction of canvas width/height. */
  x: number
  y: number
  /** 1 = fit/fill the canvas according to `fit`. */
  scale: number
  rotation: number
}

export interface ColorFilters {
  /** 0 = neutral, -1..1 */
  brightness: number
  /** 1 = neutral, 0..2 */
  contrast: number
  /** 1 = neutral, 0..3 */
  saturation: number
}

export interface TextStyle {
  font: string
  size: number // px at 1080 canvas width
  color: string
  stroke: string
  strokeWidth: number
  background: string | null
  bold: boolean
  align: 'left' | 'center' | 'right'
  italic?: boolean
  /** Soft drop shadow. */
  shadow?: boolean
  /** Extra letter spacing in px at 1080 width. */
  letterSpacing?: number
  /** Multiple of font size. */
  lineHeight?: number
}

// ---------- Animation ----------

export type Easing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold'
export type AnimProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume'
export const ANIM_PROPS: AnimProp[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume']

export interface Keyframe {
  /** Seconds from the clip's timeline start. */
  t: number
  v: number
  /** Easing from this keyframe to the next. */
  ease?: Easing
}

export const TRANSITIONS = [
  'crossfade', 'dip-black', 'dip-white',
  'slide-left', 'slide-right', 'slide-up', 'slide-down',
  'push-left', 'push-right', 'push-up', 'push-down',
  'zoom-in', 'zoom-out',
  'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down',
  'blur', 'whip-left', 'whip-right'
] as const
export type TransitionType = (typeof TRANSITIONS)[number]

export interface Transition {
  type: TransitionType
  /** Seconds. The transition runs from this clip's start; the previous clip on the track plays on underneath. */
  duration: number
}

export const TEXT_ANIMS = ['none', 'fade', 'pop', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'zoom', 'typewriter', 'bounce', 'blur', 'drop'] as const
export type TextAnimType = (typeof TEXT_ANIMS)[number]
export interface ClipAnim {
  type: TextAnimType
  duration: number
}

export interface Crop {
  /** Fractions of the source frame removed from each side. */
  l: number
  t: number
  r: number
  b: number
}

export const BLEND_MODES = ['normal', 'screen', 'multiply', 'overlay', 'lighten', 'darken', 'add', 'difference', 'soft-light', 'hard-light'] as const
export type BlendMode = (typeof BLEND_MODES)[number]

export interface Mask {
  shape: 'rect' | 'ellipse'
  /** Centre and size, fractions of the source frame. */
  x: number
  y: number
  w: number
  h: number
  /** Corner radius for rect, fraction of the smaller side. */
  radius: number
  /** Soft edge, fraction of the smaller side. */
  feather: number
  invert: boolean
}

export interface ChromaKey {
  color: string
  /** 0.01..0.5 */
  similarity: number
  /** 0..0.5 */
  blend: number
}

// ---------- Colour ----------

export type Rgb = { r: number; g: number; b: number }
export type CurvePoint = [number, number]
export const HSL_RANGES = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const
export type HslRange = (typeof HSL_RANGES)[number]

export interface ColorGrade {
  /** Stops, -2..2 */
  exposure: number
  /** -1 (cool) .. 1 (warm) */
  temperature: number
  /** -1 (green) .. 1 (magenta) */
  tint: number
  /** -1..1 */
  highlights: number
  shadows: number
  /** Colour wheels: RGB offsets -1..1 for shadows / midtones / highlights. */
  lift: Rgb
  gamma: Rgb
  gain: Rgb
  curves: { master: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] }
  hsl: Partial<Record<HslRange, { h: number; s: number; l: number }>>
  /** 0..1 */
  vignette: number
  /** 0..1 */
  sharpen: number
  lut?: { path: string; name: string; intensity: number }
  /** Per-channel gain/offset from automatic colour matching. */
  match?: { r: [number, number]; g: [number, number]; b: [number, number] }
}

export const IDENTITY_CURVE: CurvePoint[] = [[0, 0], [1, 1]]

export function defaultGrade(): ColorGrade {
  const zero = (): Rgb => ({ r: 0, g: 0, b: 0 })
  return {
    exposure: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    lift: zero(),
    gamma: zero(),
    gain: zero(),
    curves: { master: [...IDENTITY_CURVE], r: [...IDENTITY_CURVE], g: [...IDENTITY_CURVE], b: [...IDENTITY_CURVE] },
    hsl: {},
    vignette: 0,
    sharpen: 0
  }
}

// ---------- Audio ----------

export interface AudioFx {
  /** Speech noise removal (RNNoise). */
  denoise: boolean
  /** Voice enhance: high-pass, presence boost, gentle compression. */
  enhance: boolean
  /** dB, -12..12 */
  eqLow: number
  eqMid: number
  eqHigh: number
  compressor: boolean
}

export const DEFAULT_AUDIO_FX: AudioFx = { denoise: false, enhance: false, eqLow: 0, eqMid: 0, eqHigh: 0, compressor: false }

export interface BackgroundFx {
  mode: 'blur' | 'remove' | 'color' | 'dim'
  /** Blur radius in px at 1080 width (blur) or darkness 0..1 (dim). */
  amount: number
  color: string
}

export const DEFAULT_BACKGROUND: BackgroundFx = { mode: 'blur', amount: 24, color: '#00b140' }

export interface ShapeSpec {
  type: 'rect' | 'ellipse' | 'line'
  /** Size in project pixels at 1080 width. */
  width: number
  height: number
  fill: string | null
  stroke: string | null
  strokeWidth: number
  /** Corner radius in px (rect). */
  radius: number
}

export interface Marker {
  id: string
  t: number
  label: string
  color: string
}

export interface Clip {
  id: string
  trackId: string
  /** 'adjustment' clips apply their colour/blur to everything below them on the timeline. */
  kind: 'media' | 'text' | 'shape' | 'adjustment'
  assetId?: string
  /** Timeline start. */
  start: number
  /** Source in/out (for text clips: 0..duration). */
  in: number
  out: number
  speed: number
  volume: number
  muted: boolean
  fadeIn: number
  fadeOut: number
  fit: FitMode
  transform: Transform
  filters: ColorFilters
  text?: { content: string; style: TextStyle }
  /** Auto-reframe: follow the asset's face track horizontally. */
  reframe?: boolean
  label?: string

  /** 0..1, multiplied with keyframes/fades. Default 1. */
  opacity?: number
  keyframes?: Partial<Record<AnimProp, Keyframe[]>>
  /** Transition from the previous clip on the same track into this one. */
  transition?: Transition
  animIn?: ClipAnim
  animOut?: ClipAnim
  crop?: Crop
  flipH?: boolean
  flipV?: boolean
  blend?: BlendMode
  mask?: Mask
  chroma?: ChromaKey
  grade?: ColorGrade
  /** Gaussian blur radius in px at 1080 width. */
  blur?: number
  audioFx?: AudioFx
  /** Show the frame at `in` for the whole clip. */
  freeze?: boolean
  shape?: ShapeSpec
  /** Clips that select and move together. */
  groupId?: string
  /** Video and its detached audio. */
  linkId?: string
  /** Replace or soften what's behind the person (needs the asset's matte). */
  background?: BackgroundFx
  /** A nested (combined) clip: the original clips it was rendered from, for un-nesting. */
  nested?: { clips: Clip[]; start: number }
  /** Pin an overlay to a tracked subject (asset face track of the clip below). */
  follow?: { clipId: string; dx: number; dy: number }
}

export interface Track {
  id: string
  kind: TrackKind
  name: string
  muted: boolean
  hidden: boolean
  locked: boolean
}

export type CaptionPreset = 'bold-pop' | 'clean' | 'karaoke' | 'minimal'

export interface CaptionSettings {
  enabled: boolean
  preset: CaptionPreset
  /** Max words shown at once. */
  wordsPerLine: number
  /** Vertical position, 0 = top, 1 = bottom. */
  position: number
  font: string
  size: number
  color: string
  highlight: string
  stroke: string
  uppercase: boolean
  hideFillers: boolean
  /** Colour key words (numbers, strong words, key nouns). */
  emphasis?: boolean
  emphasisColor?: string
  /** Caption the English translation instead of the original speech. */
  useTranslation?: boolean
}

export interface ProjectSettings {
  width: number
  height: number
  fps: number
  background: string
}

export interface Project {
  version: 1
  id: string
  name: string
  settings: ProjectSettings
  assets: Asset[]
  tracks: Track[]
  clips: Clip[]
  captions: CaptionSettings
  markers?: Marker[]
  audio?: ProjectAudio
}

export interface ProjectAudio {
  /** Integrated loudness target in LUFS for export, or null to leave levels alone. */
  loudness: number | null
  /** Lower music tracks while someone is speaking. */
  duck: boolean
  /** How much to duck, 0..1. */
  duckAmount: number
}

export const DEFAULT_PROJECT_AUDIO: ProjectAudio = { loudness: -14, duck: false, duckAmount: 0.6 }

export const ASPECT_PRESETS = {
  '9:16': { width: 1080, height: 1920, label: 'Reels / TikTok 9:16' },
  '4:5': { width: 1080, height: 1350, label: 'Instagram feed 4:5' },
  '1:1': { width: 1080, height: 1080, label: 'Square 1:1' },
  '16:9': { width: 1920, height: 1080, label: 'Landscape 16:9' }
} as const
export type AspectKey = keyof typeof ASPECT_PRESETS

export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: 'Inter',
  size: 72,
  color: '#ffffff',
  stroke: '#000000',
  strokeWidth: 4,
  background: null,
  bold: true,
  align: 'center'
}

export const DEFAULT_CAPTIONS: CaptionSettings = {
  enabled: false,
  preset: 'bold-pop',
  wordsPerLine: 3,
  position: 0.72,
  font: 'Inter',
  size: 84,
  color: '#ffffff',
  highlight: '#ffd400',
  stroke: '#000000',
  uppercase: true,
  hideFillers: true,
  emphasis: false,
  emphasisColor: '#4ade80',
  useTranslation: false
}

export const clipDuration = (c: Pick<Clip, 'in' | 'out' | 'speed'>): number => (c.out - c.in) / c.speed
export const clipEnd = (c: Clip): number => c.start + clipDuration(c)

export function projectDuration(p: Project): number {
  let d = 0
  for (const c of p.clips) d = Math.max(d, clipEnd(c))
  return d
}

let counter = 0
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1e6
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function createProject(name = 'Untitled reel', aspect: AspectKey = '9:16'): Project {
  const { width, height } = ASPECT_PRESETS[aspect]
  return {
    version: 1,
    id: uid('prj'),
    name,
    settings: { width, height, fps: 30, background: '#000000' },
    assets: [],
    tracks: [
      { id: 'text-1', kind: 'text', name: 'Text', muted: false, hidden: false, locked: false },
      { id: 'video-2', kind: 'video', name: 'Overlay', muted: false, hidden: false, locked: false },
      { id: 'video-1', kind: 'video', name: 'Main', muted: false, hidden: false, locked: false },
      { id: 'audio-1', kind: 'audio', name: 'Music', muted: false, hidden: false, locked: false }
    ],
    clips: [],
    captions: { ...DEFAULT_CAPTIONS },
    markers: [],
    audio: { ...DEFAULT_PROJECT_AUDIO }
  }
}

/** Fill in fields added after a project was saved (older Vanta versions). */
export function migrateProject(p: Project): Project {
  return {
    ...p,
    markers: p.markers ?? [],
    audio: { ...DEFAULT_PROJECT_AUDIO, ...(p.audio ?? {}) },
    captions: { ...DEFAULT_CAPTIONS, ...p.captions }
  }
}

export function newShapeClip(shape: ShapeSpec, trackId: string, start: number, duration = 3): Clip {
  return {
    ...newTextClip('', trackId, start, duration),
    kind: 'shape',
    text: undefined,
    shape,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    label: shape.type === 'ellipse' ? 'Circle' : shape.type === 'line' ? 'Line' : 'Rectangle'
  }
}

export function newAdjustmentClip(trackId: string, start: number, duration = 5): Clip {
  return {
    ...newTextClip('', trackId, start, duration),
    kind: 'adjustment',
    text: undefined,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    grade: defaultGrade(),
    label: 'Adjustment'
  }
}

/** Clips drawn as pictures (generated in the editor, then composited like images). */
export const isGenerated = (c: Clip): boolean => c.kind === 'text' || c.kind === 'shape'

export function newMediaClip(asset: Asset, trackId: string, start: number): Clip {
  return {
    id: uid('clip'),
    trackId,
    kind: 'media',
    assetId: asset.id,
    start,
    in: 0,
    out: asset.kind === 'image' ? 5 : asset.duration,
    speed: 1,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    fit: 'fill',
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    filters: { brightness: 0, contrast: 1, saturation: 1 },
    label: asset.name
  }
}

export function newTextClip(content: string, trackId: string, start: number, duration = 3): Clip {
  return {
    id: uid('clip'),
    trackId,
    kind: 'text',
    start,
    in: 0,
    out: duration,
    speed: 1,
    volume: 0,
    muted: true,
    fadeIn: 0,
    fadeOut: 0,
    fit: 'fit',
    transform: { x: 0, y: -0.3, scale: 1, rotation: 0 },
    filters: { brightness: 0, contrast: 1, saturation: 1 },
    text: { content, style: { ...DEFAULT_TEXT_STYLE } },
    label: content
  }
}

/** Tracks are listed top (front) to bottom (back); render order is the reverse. */
export function renderOrder(p: Project): Track[] {
  return [...p.tracks].reverse()
}

export function findAsset(p: Project, id: string | undefined): Asset | undefined {
  return id ? p.assets.find((a) => a.id === id) : undefined
}

/** Geometry of a media clip on the canvas, in canvas pixels. */
export function clipRect(
  clip: Clip,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  /** Horizontal subject centre 0..1 for auto-reframe. */
  focusX = 0.5
): { x: number; y: number; w: number; h: number } {
  // Text and shapes are drawn at their own pixel size (srcW/srcH already include the 1080-width scale).
  const s = isGenerated(clip) ? 1 : clip.fit === 'fill' ? Math.max(canvasW / srcW, canvasH / srcH) : Math.min(canvasW / srcW, canvasH / srcH)
  const w = srcW * s * clip.transform.scale
  const h = srcH * s * clip.transform.scale
  let x = (canvasW - w) / 2 + clip.transform.x * canvasW
  const y = (canvasH - h) / 2 + clip.transform.y * canvasH
  if (clip.reframe && w > canvasW) {
    // Place subject at the canvas centre, clamped so the frame always covers the canvas.
    x = canvasW / 2 - focusX * w + clip.transform.x * canvasW
    x = Math.min(0, Math.max(canvasW - w, x))
  }
  return { x, y, w, h }
}
