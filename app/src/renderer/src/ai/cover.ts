// Cover picker: samples frames across the edit and ranks them for a thumbnail — sharp, well
// exposed, colourful, with a clear face. Then exports the chosen moment as a still.
import { mainTrackId } from '@shared/autoedit'
import { sourceTime } from '@shared/anim'
import { clipEnd, findAsset, projectDuration } from '@shared/model'
import { useStore } from '../store'
import { getDetector } from './reframe'
import { preparePictures } from '../engine/exportPrep'

const S = useStore.getState

export interface CoverCandidate {
  /** Timeline time. */
  t: number
  score: number
  thumb: string
  reasons: string[]
}

/** Sharpness (Laplacian variance), exposure and colourfulness of an RGBA image. */
export function frameStats(d: Uint8ClampedArray, w: number, h: number): { sharp: number; exposure: number; colour: number } {
  const g = new Float32Array(w * h)
  let sum = 0
  let rg = 0
  let yb = 0
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    const r = d[p]
    const gg = d[p + 1]
    const b = d[p + 2]
    g[i] = 0.299 * r + 0.587 * gg + 0.114 * b
    sum += g[i]
    rg += Math.abs(r - gg)
    yb += Math.abs((r + gg) / 2 - b)
  }
  let lap = 0
  let lap2 = 0
  let n = 0
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
      lap += v
      lap2 += v * v
      n++
    }
  const mean = lap / Math.max(1, n)
  return { sharp: lap2 / Math.max(1, n) - mean * mean, exposure: sum / g.length / 255, colour: (rg + yb) / g.length / 255 }
}

export async function findCovers(count = 6): Promise<CoverCandidate[]> {
  const p = S().project
  const dur = projectDuration(p)
  const main = mainTrackId(p)
  const clips = p.clips.filter((c) => c.trackId === main && c.kind === 'media').sort((a, b) => a.start - b.start)
  if (!clips.length || dur <= 0) throw new Error('Add a video to the timeline first')
  const n = Math.min(36, Math.max(8, Math.round(dur / 2)))
  const samples: { t: number; assetId: string; s: number }[] = []
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * dur
    const c = clips.find((x) => t >= x.start && t < clipEnd(x))
    const a = findAsset(p, c?.assetId)
    if (c && a && a.kind !== 'audio') samples.push({ t, assetId: a.id, s: a.kind === 'image' ? 0 : sourceTime(c, t) })
  }
  let det: Awaited<ReturnType<typeof getDetector>> | null = null
  try {
    det = await getDetector()
  } catch {
    det = null
  }
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const scored: (CoverCandidate & { sharpRaw: number })[] = []
  const byAsset = new Map<string, typeof samples>()
  for (const s of samples) byAsset.set(s.assetId, [...(byAsset.get(s.assetId) ?? []), s])
  for (const [id, list] of byAsset) {
    const a = findAsset(p, id)!
    const jpegs = await window.vanta.grabFrames(a, list.map((x) => x.s), 256)
    for (let i = 0; i < list.length; i++) {
      const blob = new Blob([jpegs[i] as BlobPart], { type: 'image/jpeg' })
      const bmp = await createImageBitmap(blob)
      canvas.width = bmp.width
      canvas.height = bmp.height
      ctx.drawImage(bmp, 0, 0)
      const st = frameStats(ctx.getImageData(0, 0, bmp.width, bmp.height).data, bmp.width, bmp.height)
      let face = 0
      if (det) {
        const r = det.detect(bmp)
        for (const d of r.detections) {
          const b = d.boundingBox
          if (b) face = Math.max(face, (b.width * b.height) / (bmp.width * bmp.height))
        }
      }
      bmp.close()
      const reasons: string[] = []
      let score = 0
      if (face > 0) {
        score += 1 + Math.min(1, face * 12)
        reasons.push(face > 0.05 ? 'clear face' : 'face')
      }
      const expo = 1 - Math.min(1, Math.abs(st.exposure - 0.5) / 0.35)
      score += expo * 0.8
      if (expo > 0.7) reasons.push('well exposed')
      score += Math.min(1, st.colour * 6) * 0.5
      if (st.colour > 0.12) reasons.push('colourful')
      scored.push({ t: list[i].t, score, thumb: URL.createObjectURL(blob), reasons, sharpRaw: st.sharp })
    }
  }
  // Sharpness relative to this video (absolute values depend on the footage).
  const maxSharp = Math.max(1, ...scored.map((s) => s.sharpRaw))
  for (const s of scored) {
    const k = s.sharpRaw / maxSharp
    s.score += k * 1.2
    if (k > 0.6) s.reasons.unshift('sharp')
  }
  scored.sort((a, b) => b.score - a.score)
  const out: CoverCandidate[] = []
  for (const s of scored) {
    if (out.some((o) => Math.abs(o.t - s.t) < Math.max(1.5, dur / 20))) continue
    out.push({ t: s.t, score: Math.round(s.score * 100) / 100, thumb: s.thumb, reasons: s.reasons.slice(0, 3) })
    if (out.length >= count) break
  }
  return out
}

/** Export the full composite (titles included, captions optional) at `t` as a PNG. */
export async function exportCover(t: number, withCaptions: boolean): Promise<string | null> {
  const base = S().project
  const p = { ...base, captions: { ...base.captions, enabled: base.captions.enabled && withCaptions } }
  const name = (base.name.replace(/[^\w\- ]+/g, '').trim() || 'vanta') + ' cover'
  const out = await window.vanta.pickExportPath(name, 'png')
  if (!out) return null
  const pics = await preparePictures(p)
  await window.vanta.exportProject(p, { output: out, quality: 'high', format: 'png', range: [t, t + 1 / p.settings.fps], overlays: pics.overlays, masks: pics.masks, title: 'Cover image' })
  S().notify('Exporting the cover image')
  return out
}
