import { create } from 'zustand'
import type { Asset, Clip, Project } from '@shared/model'
import { createProject, projectDuration } from '@shared/model'
import type { JobInfo } from '@shared/ipc'

const HISTORY_LIMIT = 100

export type LeftTab = 'media' | 'text' | 'captions' | 'ai'

interface State {
  project: Project
  projectPath: string | null
  dirty: boolean
  past: Project[]
  future: Project[]
  selection: string[]
  playhead: number
  playing: boolean
  zoom: number // px per second
  snapping: boolean
  rippleDelete: boolean
  leftTab: LeftTab
  jobs: Record<string, JobInfo>
  toast: { id: number; text: string; kind: 'info' | 'error' } | null
  exportOpen: boolean

  /** Commit an undoable change. */
  commit: (fn: (p: Project) => Project, opts?: { coalesce?: string }) => void
  /** Non-undoable patch (background analysis results etc.). */
  patchAsset: (id: string, patch: Partial<Asset>) => void
  updateClip: (id: string, patch: Partial<Clip> | ((c: Clip) => Partial<Clip>), coalesce?: string) => void
  undo: () => void
  redo: () => void
  load: (p: Project, path: string | null) => void
  setPath: (path: string | null) => void
  select: (ids: string[]) => void
  setPlayhead: (t: number) => void
  setPlaying: (v: boolean) => void
  setZoom: (z: number) => void
  set: (patch: Partial<Pick<State, 'snapping' | 'rippleDelete' | 'leftTab' | 'exportOpen'>>) => void
  setJob: (j: JobInfo) => void
  notify: (text: string, kind?: 'info' | 'error') => void
}

let lastCoalesce: { key: string; at: number } | null = null

export const useStore = create<State>((set, get) => ({
  project: createProject(),
  projectPath: null,
  dirty: false,
  past: [],
  future: [],
  selection: [],
  playhead: 0,
  playing: false,
  zoom: 60,
  snapping: true,
  rippleDelete: true,
  leftTab: 'media',
  jobs: {},
  toast: null,
  exportOpen: false,

  commit: (fn, opts) => {
    const before = get().project
    const after = fn(before)
    if (after === before) return
    const now = Date.now()
    // Slider drags and typing produce many commits; merge them into one undo step.
    const merge = opts?.coalesce && lastCoalesce?.key === opts.coalesce && now - lastCoalesce.at < 800
    lastCoalesce = opts?.coalesce ? { key: opts.coalesce, at: now } : null
    const past = merge ? get().past : [...get().past, before].slice(-HISTORY_LIMIT)
    const ids = new Set(after.clips.map((c) => c.id))
    set({ project: after, past, future: [], dirty: true, selection: get().selection.filter((id) => ids.has(id)) })
  },
  patchAsset: (id, patch) => {
    const apply = (p: Project): Project => ({ ...p, assets: p.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)) })
    set({ project: apply(get().project), past: get().past.map(apply), future: get().future.map(apply) })
  },
  updateClip: (id, patch, coalesce) =>
    get().commit(
      (p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)) }),
      { coalesce: coalesce ? `${id}:${coalesce}` : undefined }
    ),
  undo: () => {
    const { past, project, future } = get()
    if (!past.length) return
    lastCoalesce = null
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], dirty: true })
  },
  redo: () => {
    const { past, project, future } = get()
    if (!future.length) return
    lastCoalesce = null
    set({ project: future[0], past: [...past, project], future: future.slice(1), dirty: true })
  },
  load: (p, path) => set({ project: p, projectPath: path, past: [], future: [], selection: [], playhead: 0, playing: false, dirty: false }),
  setPath: (path) => set({ projectPath: path, dirty: false }),
  select: (ids) => set({ selection: ids }),
  setPlayhead: (t) => set({ playhead: Math.max(0, Math.min(t, Math.max(projectDuration(get().project), 0))) }),
  setPlaying: (v) => set({ playing: v }),
  setZoom: (z) => set({ zoom: Math.max(4, Math.min(600, z)) }),
  set: (patch) => set(patch),
  setJob: (j) => set({ jobs: { ...get().jobs, [j.id]: j } }),
  notify: (text, kind = 'info') => set({ toast: { id: Date.now(), text, kind } })
}))

export const selectedClips = (s: Pick<State, 'project' | 'selection'>): Clip[] => s.project.clips.filter((c) => s.selection.includes(c.id))
