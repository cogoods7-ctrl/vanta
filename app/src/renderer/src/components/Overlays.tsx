// Floating UI: context menu, history, shortcuts sheet, welcome screen, crash recovery, missing media.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Project } from '@shared/model'
import type { RecentProject } from '@shared/ipc'
import { useStore } from '../store'
import { importDialog, loadProject, openProject, relinkMissing } from '../actions'
import { Icon } from './Icon'
import { COMMANDS, type CommandId, MENU_SHORTCUTS, bindingsFor, comboOf, loadCustom, prettyCombo, reserved, saveCustom } from '@shared/keymap'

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

export function ShortcutsDialog() {
  const open = useStore((s) => s.shortcutsOpen)
  const [custom, setCustom] = useState(loadCustom)
  const [capture, setCapture] = useState<CommandId | null>(null)
  const [warn, setWarn] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    S().set({ capturingKeys: capture !== null })
    if (!capture) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return
      if (e.key === 'Escape') {
        setCapture(null)
        return
      }
      const combo = comboOf(e)
      const why = reserved(combo)
      if (why) {
        setWarn(`${prettyCombo(combo)}: ${why.toLowerCase()}`)
        return
      }
      // Take the key away from any other command that had it.
      const next = { ...custom }
      for (const c of COMMANDS) {
        const keys = bindingsFor(c.id, next)
        if (c.id !== capture && keys.includes(combo)) {
          next[c.id] = keys.filter((k) => k !== combo)
          setWarn(`${prettyCombo(combo)} was “${c.label}” — that one now has ${next[c.id]!.length ? next[c.id]!.map(prettyCombo).join(', ') : 'no key'}.`)
        }
      }
      next[capture] = [combo]
      saveCustom(next)
      setCustom(next)
      setCapture(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capture, custom])

  if (!open) return null
  const close = (): void => {
    setCapture(null)
    setWarn(null)
    S().set({ shortcutsOpen: false, capturingKeys: false })
  }
  const reset = (id?: CommandId): void => {
    const next = { ...custom }
    if (id) delete next[id]
    saveCustom(id ? next : {})
    setCustom(id ? next : {})
    setWarn(null)
  }
  const q = query.trim().toLowerCase()
  const groups = ['Playback', 'Editing', 'Tools', 'View'] as const
  const changed = Object.keys(custom).length > 0
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal modal-wide shortcuts-modal">
        <div className="modal-head">
          <h3>Keyboard shortcuts</h3>
          <input className="input" placeholder="Search…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ maxWidth: 200 }} />
          {changed && <button className="btn small ghost" onClick={() => reset()}>Reset all</button>}
          <button className="icon-btn" onClick={close}><Icon name="close" /></button>
        </div>
        <p className="small dim" style={{ margin: '0 0 10px' }}>{capture ? 'Press the new key combination (Esc to cancel)…' : 'Click a shortcut to change it.'}</p>
        {warn && <p className="small warn-line">{warn}</p>}
        <div className="shortcut-cols">
          {groups.map((g) => {
            const items = COMMANDS.filter((c) => c.group === g && (!q || c.label.toLowerCase().includes(q)))
            if (!items.length) return null
            return (
              <div key={g} className="shortcut-group">
                <h4>{g}</h4>
                {items.map((c) => {
                  const keys = bindingsFor(c.id, custom)
                  return (
                    <div key={c.id} className={`shortcut-row ${capture === c.id ? 'capturing' : ''}`}>
                      <button className="kbd-btn" onClick={() => { setWarn(null); setCapture(capture === c.id ? null : c.id) }} title="Change shortcut">
                        {capture === c.id ? <kbd>…</kbd> : keys.length ? keys.map((k) => <kbd key={k}>{prettyCombo(k)}</kbd>) : <kbd className="dim">none</kbd>}
                      </button>
                      <span>{c.label}</span>
                      {custom[c.id] && <button className="link small" onClick={() => reset(c.id)}>Reset</button>}
                    </div>
                  )
                })}
              </div>
            )
          })}
          {(!q || 'project'.includes(q)) && (
            <div className="shortcut-group">
              <h4>Menu</h4>
              {MENU_SHORTCUTS.map(([k, d]) => (
                <div key={k} className="shortcut-row"><kbd>{k}</kbd><span>{d}</span></div>
              ))}
              <div className="shortcut-row"><kbd>⌥-click</kbd><span>Select one clip of a group or link</span></div>
            </div>
          )}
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
