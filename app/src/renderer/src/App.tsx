import { useEffect } from 'react'
import { type LeftTab, type Tool, useStore } from './store'
import { deleteSelection, duplicateSelection, importDialog, importPaths, newProject, openProject, saveProject, splitAtPlayhead } from './actions'
import { addMarker, addTextClip, copy, group, jumpCut, jumpMarker, keyTransform, paste, pasteAttributes, trimToPlayhead, ungroup } from './editing'
import { Timeline } from './components/Timeline'
import { Preview, previewEngine, shuttle } from './components/Preview'
import { Inspector } from './components/Inspector'
import { MediaPanel } from './components/MediaPanel'
import { AudioPanel, EffectsPanel, ElementsPanel, TextPanel, TransitionsPanel } from './components/Panels'
import { CaptionsPanel } from './components/CaptionsPanel'
import { AiPanel } from './components/AiPanel'
import { ExportDialog, Toast, TopBar } from './components/Chrome'
import { ContextMenu, HistoryPanel, MissingBanner, RecoveryPrompt, ShortcutsDialog } from './components/Overlays'
import { Icon } from './components/Icon'
import { projectDuration } from '@shared/model'

const TABS: { id: LeftTab; label: string; icon: string }[] = [
  { id: 'media', label: 'Media', icon: 'media' },
  { id: 'text', label: 'Text', icon: 'text' },
  { id: 'elements', label: 'Elements', icon: 'shapes' },
  { id: 'transitions', label: 'Transitions', icon: 'transition' },
  { id: 'effects', label: 'Effects', icon: 'effects' },
  { id: 'audio', label: 'Audio', icon: 'wave' },
  { id: 'captions', label: 'Captions', icon: 'captions' },
  { id: 'ai', label: 'AI', icon: 'sparkle' }
]

const TOOL_KEYS: Record<string, Tool> = { v: 'select', b: 'ripple', n: 'roll', y: 'slip', u: 'slide', c: 'razor' }
const AUTOSAVE_MS = 10_000

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable
}

/** J/K/L: each J or L press speeds up in that direction; K stops. */
function shuttleKey(key: 'j' | 'k' | 'l'): void {
  const st = useStore.getState()
  if (key === 'k') {
    st.setPlaying(false)
    return
  }
  const cur = st.playing ? previewEngine?.shuttle ?? 1 : 0
  const dir = key === 'l' ? 1 : -1
  const next = Math.sign(cur) === dir ? Math.max(-8, Math.min(8, cur * 2)) : dir
  shuttle.rate = next
  if (st.playing) previewEngine?.play(next)
  else st.setPlaying(true)
}

export function App() {
  const tab = useStore((s) => s.leftTab)
  const name = useStore((s) => s.project.name)
  const dirty = useStore((s) => s.dirty)

  useEffect(() => {
    window.vanta.setWindowTitle(name, dirty)
  }, [name, dirty])

  useEffect(() => {
    const st = useStore.getState
    const offs = [
      window.vanta.onAssetUpdate((id, patch) => st().patchAsset(id, patch)),
      window.vanta.onJob((j) => {
        st().setJob(j)
        if (j.status === 'failed' && j.kind !== 'thumbs') st().notify(`${j.title} failed`, 'error')
      }),
      window.vanta.onOpenPath((path) => {
        if (/\.vanta$/i.test(path)) void openProject(path)
        else void importPaths([path], st().project.clips.length === 0)
      }),
      window.vanta.onMenu((cmd) => {
        const actions: Record<string, () => void> = {
          new: newProject,
          open: () => void openProject(),
          save: () => void saveProject(),
          saveAs: () => void saveProject(true),
          import: () => void importDialog(),
          export: () => st().project.clips.length && st().set({ exportOpen: true }),
          undo: () => st().undo(),
          redo: () => st().redo(),
          safeZones: () => st().set({ safeZones: !st().safeZones }),
          shortcuts: () => st().set({ shortcutsOpen: !st().shortcutsOpen }),
          history: () => st().set({ historyOpen: !st().historyOpen })
        }
        if (cmd.startsWith('openRecent:')) void openProject(cmd.slice('openRecent:'.length))
        else actions[cmd]?.()
      })
    ]

    const onKey = (e: KeyboardEvent): void => {
      if (isTyping(e)) return
      const s = st()
      if (s.contextMenu) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()
      const fps = s.project.settings.fps
      const seek = (t: number): void => {
        s.setPlaying(false)
        s.setPlayhead(t)
        previewEngine?.seek(st().playhead)
      }
      if (e.code === 'Space') {
        e.preventDefault()
        shuttle.rate = 1
        s.setPlaying(!s.playing)
      } else if (mod) {
        if (key === 'd') duplicateSelection()
        else if (key === 'a') s.select(s.project.clips.map((c) => c.id))
        else if (key === 'c') copy()
        else if (key === 'x') copy(true)
        else if (key === 'v' && e.altKey) pasteAttributes('all')
        else if (key === 'v') paste()
        else if (key === 'g' && e.shiftKey && !e.altKey) ungroup()
        else if (key === 'g' && !e.shiftKey) group()
        else if (key === 'y') s.set({ historyOpen: !s.historyOpen })
        else if (key === '/') s.set({ shortcutsOpen: !s.shortcutsOpen })
        else return
        e.preventDefault()
      } else if (e.altKey && key === 'k') {
        e.preventDefault()
        keyTransform()
      } else if (key === 'j' || key === 'k' || key === 'l') shuttleKey(key)
      else if (key === 's') splitAtPlayhead()
      else if (key === 'q') trimToPlayhead('start')
      else if (key === 'w') trimToPlayhead('end')
      else if (key === 'm' && e.shiftKey) jumpMarker(1)
      else if (key === 'm') addMarker()
      else if (key === 't') addTextClip('Your text')
      else if (key === 'z' && e.shiftKey) {
        const el = document.querySelector('.timeline-scroll') as HTMLElement | null
        if (el) s.setZoom((el.clientWidth - 40) / Math.max(5, projectDuration(s.project)))
      } else if (TOOL_KEYS[key] && !e.shiftKey) s.set({ tool: TOOL_KEYS[key] })
      else if ((e.key === 'Backspace' || e.key === 'Delete') && s.selection.length) {
        e.preventDefault()
        deleteSelection(e.shiftKey ? !s.rippleDelete : s.rippleDelete)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const d = (e.shiftKey ? 1 : 1 / fps) * (e.key === 'ArrowLeft' ? -1 : 1)
        seek(s.playhead + d)
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        s.setPlaying(false)
        jumpCut(e.key === 'ArrowUp' ? -1 : 1)
      } else if (e.key === 'Home') seek(0)
      else if (e.key === 'End') seek(projectDuration(s.project))
      else if (e.key === '=' || e.key === '+') s.setZoom(s.zoom * 1.25)
      else if (e.key === '-') s.setZoom(s.zoom / 1.25)
      else if (e.key === 'Escape') {
        if (s.eyedropper) s.set({ eyedropper: null })
        else if (s.tool !== 'select') s.set({ tool: 'select' })
        else s.select([])
      } else if (e.key === '?') s.set({ shortcutsOpen: true })
    }

    // Files dragged in from Finder.
    const onDragOver = (e: DragEvent): void => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    const onDrop = (e: DragEvent): void => {
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      const paths = [...e.dataTransfer.files].map((f) => window.vanta.pathForFile(f)).filter(Boolean)
      const project = paths.find((p) => /\.vanta$/i.test(p))
      if (project) void openProject(project)
      else void importPaths(paths, st().project.clips.length === 0)
    }
    const beforeUnload = (e: BeforeUnloadEvent): void => {
      if (st().dirty && st().project.clips.length) e.returnValue = 'unsaved'
    }

    // Autosave a recovery copy while there are unsaved changes.
    let lastSaved: unknown = null
    const autosave = setInterval(() => {
      const s = st()
      if (!s.dirty || !s.project.clips.length || s.project === lastSaved) return
      lastSaved = s.project
      void window.vanta.autosave(s.project, s.projectPath).catch(() => undefined)
    }, AUTOSAVE_MS)

    window.addEventListener('keydown', onKey)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('beforeunload', beforeUnload)
    return () => {
      offs.forEach((f) => f())
      clearInterval(autosave)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('beforeunload', beforeUnload)
    }
  }, [])

  return (
    <div className={`app platform-${window.vanta.platform}`}>
      <TopBar />
      <MissingBanner />
      <div className="workspace">
        <nav className="rail" aria-label="Panels">
          {TABS.map((t) => (
            <button key={t.id} className={`rail-btn ${tab === t.id ? 'on' : ''}`} onClick={() => useStore.getState().set({ leftTab: t.id })} title={t.label}>
              <Icon name={t.icon} size={18} />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
        <div className="left">
          {tab === 'media' && <MediaPanel />}
          {tab === 'text' && <TextPanel />}
          {tab === 'elements' && <ElementsPanel />}
          {tab === 'transitions' && <TransitionsPanel />}
          {tab === 'effects' && <EffectsPanel />}
          {tab === 'audio' && <AudioPanel />}
          {tab === 'captions' && <CaptionsPanel />}
          {tab === 'ai' && <AiPanel />}
        </div>
        <Preview />
        <Inspector />
      </div>
      <Timeline />
      <ExportDialog />
      <ShortcutsDialog />
      <HistoryPanel />
      <RecoveryPrompt />
      <ContextMenu />
      <Toast />
    </div>
  )
}
