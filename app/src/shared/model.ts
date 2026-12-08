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
  faceTrack?: FaceTrack
  scenes?: SceneFrame[]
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
}

export interface Clip {
  id: string
  trackId: string
  kind: 'media' | 'text'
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
}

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
  hideFillers: true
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
    captions: { ...DEFAULT_CAPTIONS }
  }
}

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
  const s = clip.fit === 'fill' ? Math.max(canvasW / srcW, canvasH / srcH) : Math.min(canvasW / srcW, canvasH / srcH)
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
