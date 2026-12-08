import { useEffect } from 'react'
import { useStore, type LeftTab } from './store'
import { deleteSelection, duplicateSelection, importDialog, importPaths, newProject, openProject, saveProject, splitAtPlayhead } from './actions'
import { Timeline } from './components/Timeline'
import { Preview, previewEngine } from './components/Preview'
import { Inspector } from './components/Inspector'
import { MediaPanel, TextPanel } from './components/MediaPanel'
import { CaptionsPanel } from './components/CaptionsPanel'
import { AiPanel } from './components/AiPanel'
import { ExportDialog, Toast, TopBar } from './components/Chrome'
import { Icon } from './components/Icon'

const TABS: { id: LeftTab; label: string; icon: string }[] = [
  { id: 'media', label: 'Media', icon: 'media' },
  { id: 'text', label: 'Text', icon: 'text' },
  { id: 'captions', label: 'Captions', icon: 'captions' },
  { id: 'ai', label: 'AI', icon: 'sparkle' }
]

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable
}

export function App() {
  const tab = useStore((s) => s.leftTab)

  useEffect(() => {
    const st = useStore.getState
    const offs = [
      window.vanta.onAssetUpdate((id, patch) => st().patchAsset(id, patch)),
      window.vanta.onJob((j) => {
        st().setJob(j)
        if (j.status === 'failed' && j.kind !== 'thumbs') st().notify(`${j.title} failed`, 'error')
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
          redo: () => st().redo()
        }
        actions[cmd]?.()
      })
    ]
    const onKey = (e: KeyboardEvent): void => {
      if (isTyping(e)) return
      const s = st()
      const mod = e.metaKey || e.ctrlKey
      if (e.code === 'Space') {
        e.preventDefault()
        s.setPlaying(!s.playing)
      } else if (e.key === 's' && !mod) splitAtPlayhead()
      else if ((e.key === 'Backspace' || e.key === 'Delete') && s.selection.length) {
        e.preventDefault()
        deleteSelection(e.shiftKey ? !s.rippleDelete : s.rippleDelete)
      } else if (e.key === 'd' && mod) {
        e.preventDefault()
        duplicateSelection()
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const d = (e.shiftKey ? 1 : 1 / s.project.settings.fps) * (e.key === 'ArrowLeft' ? -1 : 1)
        s.setPlaying(false)
        s.setPlayhead(s.playhead + d)
        previewEngine?.seek(st().playhead)
      } else if (e.key === 'Home') s.setPlayhead(0)
      else if (e.key === '=' || e.key === '+') s.setZoom(s.zoom * 1.25)
      else if (e.key === '-') s.setZoom(s.zoom / 1.25)
      else if (e.key === 'Escape') s.select([])
      else if (e.key === 'a' && mod) {
        e.preventDefault()
        s.select(s.project.clips.map((c) => c.id))
      }
    }
    // Files dragged in from Finder.
    const onDragOver = (e: DragEvent): void => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    const onDrop = (e: DragEvent): void => {
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      const paths = [...e.dataTransfer.files].map((f) => window.vanta.pathForFile(f)).filter(Boolean)
      void importPaths(paths, st().project.clips.length === 0)
    }
    const beforeUnload = (e: BeforeUnloadEvent): void => {
      if (st().dirty && st().project.clips.length) e.returnValue = 'unsaved'
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('beforeunload', beforeUnload)
    return () => {
      offs.forEach((f) => f())
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('beforeunload', beforeUnload)
    }
  }, [])

  return (
    <div className={`app platform-${window.vanta.platform}`}>
      <TopBar />
      <div className="workspace">
        <nav className="rail">
          {TABS.map((t) => (
            <button key={t.id} className={`rail-btn ${tab === t.id ? 'on' : ''}`} onClick={() => useStore.getState().set({ leftTab: t.id })}>
              <Icon name={t.icon} size={18} />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
        <div className="left">
          {tab === 'media' && <MediaPanel />}
          {tab === 'text' && <TextPanel />}
          {tab === 'captions' && <CaptionsPanel />}
          {tab === 'ai' && <AiPanel />}
        </div>
        <Preview />
        <Inspector />
      </div>
      <Timeline />
      <ExportDialog />
      <Toast />
    </div>
  )
}
