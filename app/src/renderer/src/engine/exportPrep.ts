// Before an export: draw the text/shape pictures and masks the exporter composites.
import type { Project } from '@shared/model'
import { findAsset, isGenerated } from '@shared/model'
import { canvasPng, clipPicture, drawMask, maxScale } from './generated'

export interface PreparedPictures {
  overlays: Record<string, { png: Uint8Array; width: number; height: number }>
  masks: Record<string, Uint8Array>
}

export async function preparePictures(p: Project): Promise<PreparedPictures> {
  const overlays: PreparedPictures['overlays'] = {}
  const masks: PreparedPictures['masks'] = {}
  const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  await document.fonts.ready
  for (const c of p.clips) {
    if (hidden.has(c.trackId)) continue
    if (isGenerated(c)) {
      const first = clipPicture(c, p.settings.width, 1)
      if (!first) continue
      // Extra pixels for clips that zoom in, capped so a picture never exceeds 4096 px.
      const res = Math.min(maxScale(c), 4096 / Math.max(first.canvas.width, first.canvas.height))
      const pic = res > 1.01 ? clipPicture(c, p.settings.width, res)! : first
      overlays[c.id] = { png: await canvasPng(pic.canvas), width: pic.width, height: pic.height }
    }
    if (c.mask && c.kind === 'media') {
      const a = findAsset(p, c.assetId)
      const w = a?.width ?? p.settings.width
      const h = a?.height ?? p.settings.height
      const s = Math.min(1, 1024 / Math.max(w, h))
      masks[c.id] = await canvasPng(drawMask(c.mask, w * s, h * s))
    }
  }
  return { overlays, masks }
}
