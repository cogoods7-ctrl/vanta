// Long video → several Reels: find the strongest moments, then export each one as its own vertical,
// reframed, captioned video in one go.
import type { Highlight } from '@shared/highlights'
import { mainTrackId } from '@shared/autoedit'
import type { Project } from '@shared/model'
import { reelPath } from '@shared/writer'
import { useStore } from '../store'
import { highlights } from './assistant'
import { autoReframe } from './reframe'
import { preparePictures } from '../engine/exportPrep'
import { retarget } from '../components/Chrome'

const S = useStore.getState

export interface ReelOptions {
  vertical: boolean
  captions: boolean
  emphasis: boolean
}

export async function findReels(count: number, seconds: number): Promise<Highlight[]> {
  const all = await highlights(seconds, count)
  return all.slice(0, count)
}

/** The project as one reel: vertical, subject-following, captioned. */
export function reelProject(base: Project, o: ReelOptions): Project {
  let p: Project = {
    ...base,
    captions: o.captions ? { ...base.captions, enabled: true, emphasis: o.emphasis || base.captions.emphasis } : base.captions
  }
  if (o.vertical) {
    const main = mainTrackId(p)
    p = { ...p, clips: p.clips.map((c) => (c.trackId === main && c.kind === 'media' ? { ...c, reframe: true, fit: 'fill' as const } : c)) }
    p = retarget(p, { res: '1080', aspect: '9:16' })
  }
  return p
}

/** Export each highlight as `<name> - reel N.mp4` next to the chosen file. Returns job ids. */
export async function exportReels(items: Highlight[], o: ReelOptions): Promise<{ id: string; output: string }[]> {
  if (!items.length) return []
  const base0 = S().project
  const name = base0.name.replace(/[^\w\- ]+/g, '').trim() || 'vanta'
  const first = await window.vanta.pickExportPath(`${name} - reel 1`, 'mp4')
  if (!first) return []
  if (o.vertical) {
    // Face tracking so the vertical crop follows the speaker (skipped where already done).
    const ratio = 9 / 16
    for (const a of base0.assets.filter((x) => x.kind === 'video' && x.width / x.height > ratio + 0.05 && !x.faceTrack && base0.clips.some((c) => c.assetId === x.id))) {
      try {
        await autoReframe(a)
      } catch {
        // No tracking available: crop stays centred.
      }
    }
  }
  const base = S().project
  const p = reelProject(base, o)
  const pics = await preparePictures(p)
  const out: { id: string; output: string }[] = []
  for (let i = 0; i < items.length; i++) {
    const h = items[i]
    const output = reelPath(first, i + 1)
    const id = await window.vanta.exportProject(p, {
      output,
      quality: 'high',
      format: 'mp4-h264',
      range: [h.start, h.end],
      overlays: pics.overlays,
      masks: pics.masks,
      title: `Reel ${i + 1} · ${h.title}`
    })
    out.push({ id, output })
  }
  S().notify(`Exporting ${items.length} reels`)
  return out
}
