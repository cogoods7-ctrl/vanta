// High-level editor actions shared by menus, toolbar buttons, shortcuts and the AI assistant.
import { type Asset, type Clip, type Project, clipEnd, createProject, newMediaClip, projectDuration } from '@shared/model'
import { deleteClips, splitAt } from '@shared/timeline'
import { useStore } from './store'
import { addTextClip } from './editing'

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
  addTextClip(content)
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
  if (S().dirty && S().project.clips.length && !confirm('Discard unsaved changes?')) return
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

export async function openProject(path?: string): Promise<void> {
  if (S().dirty && S().project.clips.length && !confirm('Discard unsaved changes?')) return
  const r = await window.vanta.openProject(path)
  if (!r) return
  loadProject(r.project, r.path)
}

/** Load a project, then look for media that moved or was deleted. */
export function loadProject(p: Project, path: string | null, dirty = false): void {
  S().load(p, path)
  if (dirty) useStore.setState({ dirty: true })
  void checkMissing()
}

export async function checkMissing(): Promise<void> {
  const assets = S().project.assets
  if (!assets.length) return
  const ok = await window.vanta.exists(assets.map((a) => a.path))
  const missing = assets.filter((_, i) => !ok[i]).map((a) => a.id)
  S().set({ missing })
  for (const a of assets) if (!missing.includes(a.id)) window.vanta.prepareAsset(a)
}

/** Ask for the new location of missing files and point the project at them. */
export async function relinkMissing(): Promise<void> {
  const { project, missing } = S()
  const list = project.assets.filter((a) => missing.includes(a.id)).map((a) => ({ id: a.id, name: a.path.split(/[\\/]/).pop() ?? a.name }))
  if (!list.length) return
  const found = await window.vanta.relink(list)
  const ids = Object.keys(found)
  if (!ids.length) return
  S().commit((p) => ({ ...p, assets: p.assets.map((a) => (found[a.id] ? { ...a, path: found[a.id], proxyPath: undefined, proxyStatus: 'none', thumbs: undefined } : a)) }), { label: 'Relink media' })
  const left = missing.filter((id) => !found[id])
  S().set({ missing: left })
  for (const a of S().project.assets) if (found[a.id]) window.vanta.prepareAsset(a)
  S().notify(left.length ? `Relinked ${ids.length}. ${left.length} still missing.` : `Relinked ${ids.length} file${ids.length === 1 ? '' : 's'}.`)
}

export function formatTime(t: number, fps = 30): string {
  const sign = t < 0 ? '-' : ''
  t = Math.abs(t)
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const f = Math.floor((t % 1) * fps)
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`
}
