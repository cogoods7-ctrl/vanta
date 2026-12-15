import { create } from 'zustand'
import type { Asset, Clip, Project } from '@shared/model'
import { clipDuration, createProject, projectDuration } from '@shared/model'
import type { JobInfo } from '@shared/ipc'

const HISTORY_LIMIT = 100

export type LeftTab = 'media' | 'text' | 'elements' | 'transitions' | 'effects' | 'audio' | 'captions' | 'ai'
export type InspectorTab = 'video' | 'text' | 'animate' | 'color' | 'effects' | 'audio'
export type Tool = 'select' | 'ripple' | 'roll' | 'slip' | 'slide' | 'razor'

export interface MenuItem {
  label: string
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  action?: () => void
  /** Separator before this item. */
  sep?: boolean
}

interface State {
  project: Project
  projectPath: string | null
  dirty: boolean
  past: Project[]
  future: Project[]
  /** Undo step names, parallel to past/future. */
  pastLabels: string[]
  futureLabels: string[]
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
  inspectorTab: InspectorTab
  tool: Tool
  /** Main track closes gaps automatically. */
  magnetic: boolean
  safeZones: boolean
  /** Picking a colour from the preview (chroma key) for this clip. */
  eyedropper: string | null
  contextMenu: { x: number; y: number; items: MenuItem[] } | null
  shortcutsOpen: boolean
  /** The shortcut editor is recording a key: editor shortcuts are paused. */
  capturingKeys: boolean
  historyOpen: boolean
  clipboard: Clip[]
  attrClipboard: Clip | null
  missing: string[]

  /** Commit an undoable change. */
  commit: (fn: (p: Project) => Project, opts?: { coalesce?: string; label?: string }) => void
  /** Jump to a point in the undo history (negative = steps back). */
  jumpHistory: (steps: number) => void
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
  set: (patch: Partial<Pick<State, 'snapping' | 'rippleDelete' | 'leftTab' | 'exportOpen' | 'inspectorTab' | 'tool' | 'magnetic' | 'safeZones' | 'eyedropper' | 'contextMenu' | 'shortcutsOpen' | 'capturingKeys' | 'historyOpen' | 'clipboard' | 'attrClipboard' | 'missing'>>) => void
  setJob: (j: JobInfo) => void
  notify: (text: string, kind?: 'info' | 'error') => void
}

let lastCoalesce: { key: string; at: number } | null = null

/** A readable undo label from a coalesce key like "clip_x:scale" or "drag:clip_x". */
function labelFor(key?: string): string {
  if (!key) return 'Edit'
  const k = key.split(':').pop() ?? key
  const names: Record<string, string> = {
    scale: 'Scale', x: 'Position', y: 'Position', rot: 'Rotate', speed: 'Speed', vol: 'Volume', fi: 'Fade in', fo: 'Fade out',
    content: 'Edit text', size: 'Text size', br: 'Brightness', ct: 'Contrast', sat: 'Saturation', opacity: 'Opacity', crop: 'Crop'
  }
  if (key.startsWith('drag:')) return 'Move clip'
  if (key.startsWith('trim:')) return 'Trim clip'
  return names[k] ?? k.charAt(0).toUpperCase() + k.slice(1)
}

/** Magnetic main track: clips on the main (bottom) video track sit end to end from 0. */
export function closeMainGaps(p: Project): Project {
  const main = [...p.tracks].reverse().find((t) => t.kind === 'video')
  if (!main) return p
  const clips = p.clips.filter((c) => c.trackId === main.id).sort((a, b) => a.start - b.start)
  let t = 0
  let changed = false
  const moved = new Map<string, number>()
  for (const c of clips) {
    if (Math.abs(c.start - t) > 1e-4) {
      moved.set(c.id, t)
      changed = true
    }
    t += clipDuration(c)
  }
  if (!changed) return p
  return { ...p, clips: p.clips.map((c) => (moved.has(c.id) ? { ...c, start: moved.get(c.id)! } : c)) }
}

export const useStore = create<State>((set, get) => ({
  project: createProject(),
  projectPath: null,
  dirty: false,
  past: [],
  future: [],
  pastLabels: [],
  futureLabels: [],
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
  inspectorTab: 'video',
  tool: 'select',
  magnetic: false,
  safeZones: false,
  eyedropper: null,
  contextMenu: null,
  shortcutsOpen: false,
  capturingKeys: false,
  historyOpen: false,
  clipboard: [],
  attrClipboard: null,
  missing: [],

  commit: (fn, opts) => {
    const before = get().project
    let after = fn(before)
    if (after === before) return
    if (get().magnetic && !opts?.coalesce?.startsWith('drag:')) after = closeMainGaps(after)
    const now = Date.now()
    // Slider drags and typing produce many commits; merge them into one undo step.
    const merge = opts?.coalesce && lastCoalesce?.key === opts.coalesce && now - lastCoalesce.at < 800
    lastCoalesce = opts?.coalesce ? { key: opts.coalesce, at: now } : null
    const past = merge ? get().past : [...get().past, before].slice(-HISTORY_LIMIT)
    const pastLabels = merge ? get().pastLabels : [...get().pastLabels, opts?.label ?? labelFor(opts?.coalesce)].slice(-HISTORY_LIMIT)
    const ids = new Set(after.clips.map((c) => c.id))
    set({ project: after, past, pastLabels, future: [], futureLabels: [], dirty: true, selection: get().selection.filter((id) => ids.has(id)) })
  },
  jumpHistory: (steps) => {
    for (let i = 0; i < Math.abs(steps); i++) (steps < 0 ? get().undo : get().redo)()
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
    const { past, project, future, pastLabels, futureLabels } = get()
    if (!past.length) return
    lastCoalesce = null
    const label = pastLabels[pastLabels.length - 1] ?? 'Edit'
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], pastLabels: pastLabels.slice(0, -1), futureLabels: [label, ...futureLabels], dirty: true })
  },
  redo: () => {
    const { past, project, future, pastLabels, futureLabels } = get()
    if (!future.length) return
    lastCoalesce = null
    set({ project: future[0], past: [...past, project], future: future.slice(1), pastLabels: [...pastLabels, futureLabels[0] ?? 'Edit'], futureLabels: futureLabels.slice(1), dirty: true })
  },
  load: (p, path) => set({ project: p, projectPath: path, past: [], future: [], pastLabels: [], futureLabels: [], selection: [], playhead: 0, playing: false, dirty: false, missing: [] }),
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
