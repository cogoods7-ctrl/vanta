// Pictures the editor draws itself: text, shapes and masks.
//
// The preview draws these canvases directly, and the exporter saves the very same canvases as PNG
// for ffmpeg, so text looks identical in the editor and in the exported video (emoji included).
import type { Clip, Mask, ShapeSpec, TextStyle } from '@shared/model'

export interface Picture {
  canvas: HTMLCanvasElement
  /** Logical size in project pixels (layout size). */
  width: number
  height: number
}

/** Fonts offered for text. Bundled fonts always work; the rest are common macOS fonts. */
export const FONTS = [
  'Inter', 'Montserrat', 'Poppins',
  'Helvetica Neue', 'Avenir Next', 'Futura', 'Gill Sans', 'Arial Black', 'Impact',
  'Georgia', 'Didot', 'Baskerville', 'American Typewriter', 'Courier New', 'Menlo',
  'Marker Felt', 'Chalkboard SE', 'Noteworthy', 'Snell Roundhand', 'Copperplate', 'Rockwell'
]

let available: string[] | null = null
/** Fonts from FONTS that this Mac actually has (bundled fonts are always included). */
export function availableFonts(): string[] {
  if (available) return available
  const cv = document.createElement('canvas')
  const ctx = cv.getContext('2d')!
  const probe = 'mmmmmmmmmmlli WW@#ABCabc123'
  const width = (font: string): number => {
    ctx.font = `48px ${font}`
    return ctx.measureText(probe).width
  }
  const mono = width('monospace')
  const serif = width('serif')
  available = FONTS.filter((f, i) => i < 3 || width(`"${f}", monospace`) !== mono || width(`"${f}", serif`) !== serif)
  return available
}

const cache = new Map<string, Picture>()
const MAX_CACHE = 64

function remember(key: string, pic: Picture): Picture {
  cache.set(key, pic)
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!)
  return pic
}

function fontString(st: TextStyle, size: number): string {
  return `${st.italic ? 'italic ' : ''}${st.bold ? 800 : 500} ${size}px "${st.font}", Inter, "Apple Color Emoji", sans-serif`
}

/**
 * Draw a text clip. `projectWidth` sets the scale (styles are in px at 1080 width);
 * `res` > 1 draws extra pixels for crisp zoom-ins.
 */
export function drawText(content: string, st: TextStyle, projectWidth: number, res = 1): Picture {
  const key = `t|${content}|${JSON.stringify(st)}|${projectWidth}|${res}`
  const hit = cache.get(key)
  if (hit) return hit
  const k = projectWidth / 1080
  const size = st.size * k
  const lines = (content || ' ').split('\n')
  const lh = size * (st.lineHeight ?? 1.15)
  const pad = Math.ceil((st.background ? 18 : 0) * k + st.strokeWidth * 2 * k + (st.shadow ? 16 * k : 0) + 4)
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = fontString(st, size)
  const spacing = (st.letterSpacing ?? 0) * k
  ;(measure as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${spacing}px`
  const widths = lines.map((l) => measure.measureText(l).width)
  const textW = Math.max(1, ...widths)
  const w = Math.ceil(textW + pad * 2)
  const h = Math.ceil(lh * lines.length + pad * 2)
  const cv = document.createElement('canvas')
  cv.width = Math.max(1, Math.round(w * res))
  cv.height = Math.max(1, Math.round(h * res))
  const ctx = cv.getContext('2d')!
  ctx.scale(res, res)
  ctx.font = fontString(st, size)
  ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${spacing}px`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  lines.forEach((line, i) => {
    const lw = widths[i]
    const x = st.align === 'left' ? pad : st.align === 'right' ? w - pad - lw : (w - lw) / 2
    const y = pad + lh * i + lh / 2
    if (st.background) {
      const bp = 14 * k
      const r = Math.min(12 * k, size / 3)
      ctx.fillStyle = st.background
      ctx.beginPath()
      ctx.roundRect(x - bp, y - lh / 2 - bp / 3, lw + bp * 2, lh + (bp * 2) / 3, r)
      ctx.fill()
    }
    if (st.shadow) {
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,0.55)'
      ctx.shadowBlur = 12 * k
      ctx.shadowOffsetY = 4 * k
      ctx.fillStyle = st.color
      ctx.fillText(line, x, y)
      ctx.restore()
    }
    if (st.strokeWidth > 0 && !st.background) {
      ctx.lineJoin = 'round'
      ctx.miterLimit = 2
      ctx.lineWidth = st.strokeWidth * 2 * k
      ctx.strokeStyle = st.stroke
      ctx.strokeText(line, x, y)
    }
    ctx.fillStyle = st.color
    ctx.fillText(line, x, y)
  })
  return remember(key, { canvas: cv, width: w, height: h })
}

export function drawShape(s: ShapeSpec, projectWidth: number, res = 1): Picture {
  const key = `s|${JSON.stringify(s)}|${projectWidth}|${res}`
  const hit = cache.get(key)
  if (hit) return hit
  const k = projectWidth / 1080
  const sw = s.stroke ? s.strokeWidth * k : 0
  const w = Math.max(2, Math.ceil(s.width * k + sw))
  const h = Math.max(2, Math.ceil((s.type === 'line' ? Math.max(s.strokeWidth, 2) : s.height) * k + sw))
  const cv = document.createElement('canvas')
  cv.width = Math.round(w * res)
  cv.height = Math.round(h * res)
  const ctx = cv.getContext('2d')!
  ctx.scale(res, res)
  const x = sw / 2
  const y = sw / 2
  const iw = w - sw
  const ih = h - sw
  ctx.beginPath()
  if (s.type === 'ellipse') ctx.ellipse(w / 2, h / 2, iw / 2, ih / 2, 0, 0, Math.PI * 2)
  else if (s.type === 'line') ctx.roundRect(0, 0, w, h, h / 2)
  else ctx.roundRect(x, y, iw, ih, Math.min(s.radius * k, iw / 2, ih / 2))
  if (s.fill || s.type === 'line') {
    ctx.fillStyle = s.fill ?? s.stroke ?? '#ffffff'
    ctx.fill()
  }
  if (s.stroke && sw > 0 && s.type !== 'line') {
    ctx.lineWidth = sw
    ctx.strokeStyle = s.stroke
    ctx.stroke()
  }
  return remember(key, { canvas: cv, width: w, height: h })
}

/** The picture for a text or shape clip. */
export function clipPicture(c: Clip, projectWidth: number, res = 1): Picture | null {
  if (c.kind === 'text' && c.text) return drawText(c.text.content, c.text.style, projectWidth, res)
  if (c.kind === 'shape' && c.shape) return drawShape(c.shape, projectWidth, res)
  return null
}

/** Highest scale a clip reaches (keyframes, pop/zoom animations), for picking a drawing resolution. */
export function maxScale(c: Clip): number {
  const keys = c.keyframes?.scale?.map((k) => k.v) ?? []
  let m = Math.max(c.transform.scale, ...keys)
  if (c.animIn?.type === 'zoom' || c.animOut?.type === 'zoom') m *= 1.5
  if (c.animIn?.type === 'pop' || c.animIn?.type === 'bounce') m *= 1.15
  return Math.min(4, Math.max(1, m))
}

/** White-on-black mask picture (white = visible) at the given size. */
export function drawMask(m: Mask, w: number, h: number): HTMLCanvasElement {
  const cv = document.createElement('canvas')
  cv.width = Math.max(2, Math.round(w))
  cv.height = Math.max(2, Math.round(h))
  const ctx = cv.getContext('2d')!
  const side = Math.min(cv.width, cv.height)
  const feather = m.feather * side
  ctx.fillStyle = m.invert ? '#fff' : '#000'
  ctx.fillRect(0, 0, cv.width, cv.height)
  ctx.filter = feather > 0.5 ? `blur(${feather / 2}px)` : 'none'
  ctx.fillStyle = m.invert ? '#000' : '#fff'
  const mw = m.w * cv.width
  const mh = m.h * cv.height
  const cx = m.x * cv.width
  const cy = m.y * cv.height
  ctx.beginPath()
  if (m.shape === 'ellipse') ctx.ellipse(cx, cy, mw / 2, mh / 2, 0, 0, Math.PI * 2)
  else ctx.roundRect(cx - mw / 2, cy - mh / 2, mw, mh, m.radius * side)
  ctx.fill()
  return cv
}

const maskCache = new Map<string, HTMLCanvasElement>()
/** Mask as alpha (for compositing with destination-in), cached. */
export function maskAlpha(m: Mask, w: number, h: number): HTMLCanvasElement {
  const key = `${JSON.stringify(m)}|${Math.round(w)}|${Math.round(h)}`
  let cv = maskCache.get(key)
  if (cv) return cv
  const src = drawMask(m, w, h)
  cv = document.createElement('canvas')
  cv.width = src.width
  cv.height = src.height
  const ctx = cv.getContext('2d')!
  ctx.drawImage(src, 0, 0)
  const img = ctx.getImageData(0, 0, cv.width, cv.height)
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i + 3] = img.data[i]
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255
  }
  ctx.putImageData(img, 0, 0)
  maskCache.set(key, cv)
  if (maskCache.size > 32) maskCache.delete(maskCache.keys().next().value!)
  return cv
}

export function canvasPng(cv: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    cv.toBlob((b) => (b ? b.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject) : reject(new Error('Could not encode image'))), 'image/png')
  )
}
