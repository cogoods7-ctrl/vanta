// High-level editor actions shared by menus, toolbar buttons, shortcuts and the AI assistant.
import { type Asset, type Clip, type Project, clipEnd, createProject, newMediaClip, newTextClip, projectDuration } from '@shared/model'
import { deleteClips, splitAt } from '@shared/timeline'
import { useStore } from './store'

const S = useStore.getState

export async function importPaths(paths: string[], addToTimeline = false): Promise<Asset[]> {
  if (!paths.length) return []
  const assets = await window.vanta.importMedia(paths)
  if (!assets.length) {
    S().notify('Could not read that file.', 'error')
    return []
  }
  const existing = new Set(S().project.assets.map((a) => a.id))
  const fresh = assets.filter((a) => !existing.has(a.id))
  S().commit((p) => {
    let q: Project = { ...p, assets: [...p.assets, ...fresh] }
    if (addToTimeline) for (const a of assets) q = addAssetToTimeline(q, a)
    return q
  })
  for (const a of fresh) window.vanta.prepareAsset(a)
  return assets
}

export async function importDialog(): Promise<void> {
  const paths = await window.vanta.pickMedia()
  const wasEmpty = S().project.clips.length === 0
  await importPaths(paths, wasEmpty)
}

/** Pick the default track for an asset kind. */
export function trackFor(p: Project, a: Asset, preferOverlay = false): string {
  if (a.kind === 'audio') return p.tracks.find((t) => t.kind === 'audio')?.id ?? p.tracks[p.tracks.length - 1].id
  const video = p.tracks.filter((t) => t.kind === 'video')
  return (preferOverlay ? video[0] : video[video.length - 1])?.id ?? p.tracks[0].id
}

export function addAssetToTimeline(p: Project, a: Asset, trackId?: string, start?: number): Project {
  const track = trackId ?? trackFor(p, a)
  const end = p.clips.filter((c) => c.trackId === track).reduce((m, c) => Math.max(m, clipEnd(c)), 0)
  const clip = newMediaClip(a, track, start ?? end)
  if (a.kind === 'image') clip.fit = 'fit'
  return { ...p, clips: [...p.clips, clip] }
}

export function addText(content = 'Your text'): void {
  const p = S().project
  const track = p.tracks.find((t) => t.kind === 'text')
  if (!track) return
  const c = newTextClip(content, track.id, S().playhead, 3)
  S().commit((q) => ({ ...q, clips: [...q.clips, c] }))
  S().select([c.id])
}

export function splitAtPlayhead(): void {
  const { selection, playhead } = S()
  S().commit((p) => splitAt(p, playhead, selection.length ? selection : undefined))
}

export function deleteSelection(ripple = S().rippleDelete): void {
  const { selection } = S()
  if (!selection.length) return
  S().commit((p) => deleteClips(p, selection, ripple))
  S().select([])
}

export function duplicateSelection(): void {
  const { selection } = S()
  const dupes: Clip[] = []
  S().commit((p) => {
    for (const c of p.clips.filter((x) => selection.includes(x.id))) {
      dupes.push({ ...c, id: `${c.id}_d${Math.random().toString(36).slice(2, 6)}`, start: projectDuration(p) })
    }
    return { ...p, clips: [...p.clips, ...dupes] }
  })
  S().select(dupes.map((d) => d.id))
}

export function newProject(): void {
  if (S().dirty && !confirm('Discard unsaved changes?')) return
  S().load(createProject(), null)
}

export async function saveProject(saveAs = false): Promise<void> {
  const { project, projectPath } = S()
  const path = await window.vanta.saveProject(project, projectPath, saveAs)
  if (path) {
    S().setPath(path)
    S().notify('Project saved')
  }
}

export async function openProject(): Promise<void> {
  if (S().dirty && !confirm('Discard unsaved changes?')) return
  const r = await window.vanta.openProject()
  if (!r) return
  S().load(r.project, r.path)
  for (const a of r.project.assets) window.vanta.prepareAsset(a)
}

export function formatTime(t: number, fps = 30): string {
  const sign = t < 0 ? '-' : ''
  t = Math.abs(t)
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const f = Math.floor((t % 1) * fps)
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`
}
