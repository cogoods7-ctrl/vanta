// Nest / un-nest and "follow a face" for overlays.
import { layerState, sourceTime, trackAt } from '@shared/anim'
import { type Clip, clipEnd, findAsset, isGenerated, newMediaClip } from '@shared/model'
import { applyNest, nestProject, nestRange, unnest } from '@shared/nest'
import { useStore } from './store'
import { importPaths } from './actions'
import { preparePictures } from './engine/exportPrep'
import { autoReframe } from './ai/reframe'

const S = useStore.getState

function waitForJob(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): boolean => {
      const j = S().jobs[id]
      if (j?.status === 'done') resolve()
      else if (j && (j.status === 'failed' || j.status === 'cancelled')) reject(new Error(j.error ?? 'Render was cancelled'))
      else return false
      return true
    }
    if (check()) return
    const off = useStore.subscribe(() => check() && off())
  })
}

/** Render the selected clips into one clip that replaces them (undo or Un-nest to get them back). */
export async function nestSelection(): Promise<void> {
  const p = S().project
  const ids = S().selection.filter((id) => p.clips.some((c) => c.id === id && c.kind !== 'adjustment'))
  if (ids.length < 2) {
    S().notify('Select two or more clips to nest', 'error')
    return
  }
  const sub = nestProject(p, ids)
  const range = nestRange(sub.clips)
  const output = await window.vanta.nestPath()
  const pics = await preparePictures(sub)
  const job = await window.vanta.exportProject(sub, { output, quality: 'high', format: 'mp4-h264', range, overlays: pics.overlays, masks: pics.masks, title: `Nesting ${ids.length} clips` })
  S().notify('Rendering the nested clip…')
  await waitForJob(job)
  const [asset] = await importPaths([output])
  if (!asset) throw new Error('The nested clip could not be imported')
  // The nest goes on the lowest video track the selection used (front tracks are listed first).
  const tracks = S().project.tracks
  const used = sub.clips.map((c) => tracks.findIndex((t) => t.id === c.trackId))
  const videoIdx = used.filter((i) => tracks[i]?.kind !== 'audio')
  const trackId = tracks[Math.max(...(videoIdx.length ? videoIdx : used))].id
  const clip: Clip = { ...newMediaClip({ ...asset, name: `Nest (${ids.length} clips)` }, trackId, range[0]), label: `Nest · ${ids.length} clips` }
  S().commit((q) => applyNest({ ...q, clips: q.clips }, ids, clip), { label: 'Nest clips' })
  S().select([clip.id])
  S().notify(`Nested ${ids.length} clips`)
}

export function unnestClip(id: string): void {
  S().commit((p) => unnest(p, id), { label: 'Un-nest' })
  S().select([])
}

/** The media clip under an overlay at the playhead (the one it should follow). */
function targetFor(c: Clip): Clip | undefined {
  const p = S().project
  const t = Math.min(Math.max(S().playhead, c.start), clipEnd(c) - 0.01)
  const order = p.tracks.map((x) => x.id)
  const mine = order.indexOf(c.trackId)
  return p.clips
    .filter((o) => o.id !== c.id && o.kind === 'media' && order.indexOf(o.trackId) > mine && t >= o.start && t < clipEnd(o))
    .filter((o) => findAsset(p, o.assetId)?.kind === 'video')
    .sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId))[0]
}

/** Pin an overlay to the face in the video below it, keeping its current offset from the face. */
export async function followFace(clipId: string): Promise<void> {
  const c = S().project.clips.find((x) => x.id === clipId)
  if (!c) return
  const target = targetFor(c)
  const asset = findAsset(S().project, target?.assetId)
  if (!target || !asset) {
    S().notify('Put this over a video clip first', 'error')
    return
  }
  if (!asset.faceTrack) await autoReframe(asset)
  const p = S().project
  const a = findAsset(p, asset.id)!
  if (!a.faceTrack?.samples.length) return
  const t = Math.min(Math.max(S().playhead, Math.max(c.start, target.start)), Math.min(clipEnd(c), clipEnd(target)) - 0.01)
  const ts = layerState(p, target, { w: a.width, h: a.height }, t)
  const f = trackAt(a, sourceTime(target, t))
  const { width: W, height: H } = p.settings
  const fx = (ts.rect.x + f.cx * ts.rect.w) / W - 0.5
  const fy = (ts.rect.y + f.cy * ts.rect.h) / H - 0.5
  S().commit(
    (q) => ({ ...q, clips: q.clips.map((x) => (x.id === clipId ? { ...x, follow: { clipId: target.id, dx: x.transform.x - fx, dy: x.transform.y - fy } } : x)) }),
    { label: 'Follow face' }
  )
  S().notify(isGenerated(c) ? 'Now follows the face' : 'Overlay now follows the face')
}

export function stopFollowing(clipId: string): void {
  S().commit((q) => ({ ...q, clips: q.clips.map((x) => (x.id === clipId ? { ...x, follow: undefined } : x)) }), { label: 'Stop following' })
}
