// Floating UI: context menu, history, shortcuts sheet, welcome screen, crash recovery, missing media.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Project } from '@shared/model'
import type { RecentProject } from '@shared/ipc'
import { useStore } from '../store'
import { importDialog, loadProject, openProject, relinkMissing } from '../actions'
import { Icon } from './Icon'

const S = useStore.getState

export function ContextMenu() {
  const menu = useStore((s) => s.contextMenu)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null)
    const r = ref.current.getBoundingClientRect()
    setPos({ x: Math.min(menu.x, window.innerWidth - r.width - 8), y: Math.min(menu.y, window.innerHeight - r.height - 8) })
  }, [menu])
  useEffect(() => {
    if (!menu) return
    const close = (): void => S().set({ contextMenu: null })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])
  if (!menu) return null
  return (
    <div className="menu-bg" onMouseDown={() => S().set({ contextMenu: null })} onContextMenu={(e) => { e.preventDefault(); S().set({ contextMenu: null }) }}>
      <div ref={ref} className="ctx-menu" role="menu" style={{ left: pos?.x ?? menu.x, top: pos?.y ?? menu.y, visibility: pos ? 'visible' : 'hidden' }} onMouseDown={(e) => e.stopPropagation()}>
        {menu.items.map((it, i) => (
          <div key={i}>
            {it.sep && i > 0 && <div className="ctx-sep" />}
            <button
              role="menuitem"
              className={`ctx-item ${it.danger ? 'danger' : ''}`}
              disabled={it.disabled}
              onClick={() => {
                S().set({ contextMenu: null })
                it.action?.()
              }}
            >
              <span>{it.label}</span>
              {it.shortcut && <span className="mono dim small">{it.shortcut}</span>}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

export function HistoryPanel() {
  const open = useStore((s) => s.historyOpen)
  const past = useStore((s) => s.pastLabels)
  const future = useStore((s) => s.futureLabels)
  if (!open) return null
  return (
    <div className="history-pop">
      <div className="panel-head">
        <h3>History</h3>
        <button className="icon-btn" onClick={() => S().set({ historyOpen: false })}><Icon name="close" /></button>
      </div>
      <div className="history-list">
        <button className={`history-item ${past.length === 0 ? 'current' : ''}`} onClick={() => S().jumpHistory(-past.length)}>Opened project</button>
        {past.map((l, i) => (
          <button key={`p${i}`} className={`history-item ${i === past.length - 1 ? 'current' : ''}`} onClick={() => S().jumpHistory(i + 1 - past.length)}>{l}</button>
        ))}
        {future.map((l, i) => (
          <button key={`f${i}`} className="history-item undone" onClick={() => S().jumpHistory(i + 1)}>{l}</button>
        ))}
      </div>
    </div>
  )
}

export const SHORTCUTS: { group: string; items: [string, string][] }[] = [
  { group: 'Playback', items: [['Space', 'Play / pause'], ['J / K / L', 'Reverse, stop, forward (press again to go faster)'], ['← / →', 'Previous / next frame'], ['⇧← / ⇧→', 'Back / forward 1 second'], ['Home / End', 'Start / end'], ['↑ / ↓', 'Previous / next cut'], ['⌘⇧F', 'Full-screen preview']] },
  { group: 'Editing', items: [['S', 'Split at playhead'], ['Q / W', 'Trim start / end to playhead'], ['⌫', 'Delete (ripple if Ripple is on)'], ['⇧⌫', 'Delete the other way'], ['⌘C / ⌘X / ⌘V', 'Copy / cut / paste at playhead'], ['⌥⌘V', 'Paste attributes'], ['⌘D', 'Duplicate'], ['⌘G / ⇧⌘G', 'Group / ungroup'], ['M', 'Add marker'], ['⇧M', 'Next marker'], ['⌥K', 'Keyframe position, scale and rotation'], ['T', 'Add text']] },
  { group: 'Tools', items: [['V', 'Select'], ['B', 'Ripple trim'], ['N', 'Roll edit'], ['Y', 'Slip'], ['U', 'Slide'], ['C', 'Razor'], ['⌥-click', 'Select one clip of a group or link']] },
  { group: 'View', items: [['= / −', 'Zoom timeline'], ['⇧Z', 'Zoom to fit'], ['⌘⇧G', 'Safe zones'], ['⌘Y', 'History'], ['⌘/', 'This sheet']] },
  { group: 'Project', items: [['⌘N', 'New'], ['⌘O', 'Open'], ['⌘S / ⇧⌘S', 'Save / Save as'], ['⌘I', 'Import media'], ['⌘E', 'Export'], ['⌘Z / ⇧⌘Z', 'Undo / redo']] }
]

export function ShortcutsDialog() {
  const open = useStore((s) => s.shortcutsOpen)
  if (!open) return null
  const close = (): void => S().set({ shortcutsOpen: false })
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal modal-wide">
        <div className="modal-head">
          <h3>Keyboard shortcuts</h3>
          <button className="icon-btn" onClick={close}><Icon name="close" /></button>
        </div>
        <div className="shortcut-cols">
          {SHORTCUTS.map((g) => (
            <div key={g.group} className="shortcut-group">
              <h4>{g.group}</h4>
              {g.items.map(([k, d]) => (
                <div key={k} className="shortcut-row"><kbd>{k}</kbd><span>{d}</span></div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

const ago = (t: number): string => {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

/** Shown in the preview area of an empty project. */
export function Welcome() {
  const [recent, setRecent] = useState<RecentProject[]>([])
  useEffect(() => {
    void window.vanta.recentProjects().then(setRecent)
  }, [])
  return (
    <div className="welcome">
      <div className="welcome-mark"><span className="logo-mark" /></div>
      <h2>Start a reel</h2>
      <p className="dim">Drop videos anywhere in this window, or</p>
      <div className="row center">
        <button className="btn primary" onClick={() => void importDialog()}><Icon name="plus" /> Import media</button>
        <button className="btn ghost" onClick={() => void openProject()}><Icon name="folder" /> Open project</button>
      </div>
      {recent.length > 0 && (
        <div className="recent">
          <div className="panel-label">Recent</div>
          {recent.slice(0, 6).map((r) => (
            <button key={r.path} className="recent-item" onClick={() => void openProject(r.path)} title={r.path}>
              <span className="ellipsis">{r.name}</span>
              <span className="dim small">{ago(r.openedAt)}</span>
            </button>
          ))}
        </div>
      )}
      <p className="dim small">Press <kbd>⌘/</kbd> for keyboard shortcuts.</p>
    </div>
  )
}

/** Offers the autosaved copy when the last session didn't close cleanly. */
export function RecoveryPrompt() {
  const [found, setFound] = useState<{ project: Project; savedAt: number; path: string | null } | null>(null)
  useEffect(() => {
    void window.vanta.recoverable().then(setFound)
  }, [])
  if (!found) return null
  const discard = (): void => {
    void window.vanta.clearAutosave(found.project.id)
    setFound(null)
  }
  return (
    <div className="modal-bg">
      <div className="modal">
        <div className="modal-head"><h3>Recover your work?</h3></div>
        <p>Vanta closed before <b>{found.project.name}</b> was saved. An automatic copy from {ago(found.savedAt)} is available.</p>
        <div className="modal-actions">
          <div className="grow" />
          <button className="btn ghost" onClick={discard}>Discard</button>
          <button className="btn primary" onClick={() => {
            loadProject(found.project, found.path, true)
            setFound(null)
          }}>Recover</button>
        </div>
      </div>
    </div>
  )
}

export function MissingBanner() {
  const missing = useStore((s) => s.missing)
  if (!missing.length) return null
  return (
    <div className="banner">
      <span><b>{missing.length} media file{missing.length === 1 ? ' is' : 's are'} missing.</b> They were moved, renamed or deleted.</span>
      <div className="grow" />
      <button className="btn small primary" onClick={() => void relinkMissing()}>Locate…</button>
      <button className="icon-btn" onClick={() => S().set({ missing: [] })}><Icon name="close" /></button>
    </div>
  )
}
