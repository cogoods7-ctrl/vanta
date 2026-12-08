// App chrome: top bar, job tray, toasts and the export dialog.
import { useEffect, useState } from 'react'
import type { ExportQuality } from '@shared/ipc'
import { projectDuration } from '@shared/model'
import { useStore } from '../store'
import { formatTime } from '../actions'
import { Icon } from './Icon'
import { cancelLocalJob } from '../localJobs'

const cancelJob = (id: string): void => {
  if (!cancelLocalJob(id)) window.vanta.cancelJob(id)
}

export function TopBar() {
  const name = useStore((s) => s.project.name)
  const dirty = useStore((s) => s.dirty)
  const canUndo = useStore((s) => s.past.length > 0)
  const canRedo = useStore((s) => s.future.length > 0)
  const hasClips = useStore((s) => s.project.clips.length > 0)
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo-mark" />
        <span className="logo-word">VANTA</span>
      </div>
      <div className="project-name">
        <span className="ellipsis">{name}</span>
        {dirty && <span className="dot" title="Unsaved changes" />}
      </div>
      <div className="grow" />
      <JobTray />
      <button className="icon-btn" title="Undo (⌘Z)" disabled={!canUndo} onClick={() => useStore.getState().undo()}><Icon name="undo" /></button>
      <button className="icon-btn" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={() => useStore.getState().redo()}><Icon name="redo" /></button>
      <button className="btn primary" disabled={!hasClips} onClick={() => useStore.getState().set({ exportOpen: true })}>
        <Icon name="export" /> Export
      </button>
    </header>
  )
}

function JobTray() {
  const jobs = useStore((s) => s.jobs)
  const [open, setOpen] = useState(false)
  const active = Object.values(jobs).filter((j) => j.status === 'running' || j.status === 'queued')
  const recent = Object.values(jobs).slice(-8).reverse()
  const running = active.find((j) => j.status === 'running')
  if (!recent.length) return null
  return (
    <div className="jobtray">
      <button className={`jobtray-btn ${active.length ? 'busy' : ''}`} onClick={() => setOpen(!open)}>
        {running ? (
          <>
            <span className="spinner" />
            <span className="ellipsis">{running.title}</span>
            <span className="mono">{Math.round(running.progress * 100)}%</span>
            {active.length > 1 && <span className="dim">+{active.length - 1}</span>}
          </>
        ) : (
          <span className="dim">All tasks done</span>
        )}
      </button>
      {open && (
        <div className="jobtray-pop">
          {recent.map((j) => (
            <div key={j.id} className={`job job-${j.status}`}>
              <div className="job-title ellipsis">{j.title}</div>
              <div className="job-bar"><div style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>
              <div className="job-meta">
                <span className="mono small">{j.status === 'failed' ? 'failed' : j.status === 'running' ? `${Math.round(j.progress * 100)}%` : j.status}</span>
                {(j.status === 'running' || j.status === 'queued') && <button className="link" onClick={() => cancelJob(j.id)}>Cancel</button>}
              </div>
              {j.error && <div className="job-error small">{j.error.slice(0, 200)}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function Toast() {
  const toast = useStore((s) => s.toast)
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => useStore.setState({ toast: null }), toast.kind === 'error' ? 6000 : 3000)
    return () => clearTimeout(t)
  }, [toast])
  if (!toast) return null
  return <div className={`toast toast-${toast.kind}`}>{toast.text}</div>
}

const QUALITIES: { id: ExportQuality; label: string; note: string }[] = [
  { id: 'high', label: 'High', note: '16 Mbps · best for Reels/TikTok upload' },
  { id: 'standard', label: 'Standard', note: '10 Mbps · smaller file' },
  { id: 'small', label: 'Small', note: '5 Mbps · quick share' }
]

export function ExportDialog() {
  const open = useStore((s) => s.exportOpen)
  const project = useStore((s) => s.project)
  const jobs = useStore((s) => s.jobs)
  const [quality, setQuality] = useState<ExportQuality>('high')
  const [jobId, setJobId] = useState<string | null>(null)
  const [output, setOutput] = useState<string | null>(null)
  if (!open) return null
  const job = jobId ? jobs[jobId] : undefined
  const duration = projectDuration(project)
  const { width, height, fps } = project.settings
  const close = (): void => {
    useStore.getState().set({ exportOpen: false })
    if (job?.status !== 'running') {
      setJobId(null)
      setOutput(null)
    }
  }
  const start = async (): Promise<void> => {
    const out = await window.vanta.pickExportPath(project.name.replace(/[^\w\- ]+/g, '').trim() || 'vanta-export')
    if (!out) return
    setOutput(out)
    setJobId(await window.vanta.exportProject(useStore.getState().project, { output: out, quality }))
  }
  const mb = Math.round(((({ high: 16, standard: 10, small: 5 } as const)[quality] + 0.2) * duration) / 8)
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <div className="modal-head">
          <h3>Export video</h3>
          <button className="icon-btn" onClick={close}><Icon name="close" /></button>
        </div>
        {!job && (
          <>
            <div className="export-summary mono small">
              <span>{width}×{height}</span><span>{fps} fps</span><span>H.264 · AAC</span><span>{formatTime(duration, fps)}</span>
            </div>
            <div className="quality-list">
              {QUALITIES.map((q) => (
                <button key={q.id} className={`quality ${quality === q.id ? 'on' : ''}`} onClick={() => setQuality(q.id)}>
                  <span>{q.label}</span>
                  <span className="dim small">{q.note}</span>
                </button>
              ))}
            </div>
            <p className="dim small">About {mb} MB. Uses your Mac’s hardware encoder when available.</p>
            <div className="modal-actions">
              <button className="btn ghost" onClick={close}>Cancel</button>
              <button className="btn primary" onClick={start}><Icon name="export" /> Export</button>
            </div>
          </>
        )}
        {job && (
          <div className="export-progress">
            <div className="big-pct mono">{Math.round(job.progress * 100)}%</div>
            <div className="job-bar large"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
            <div className="dim small">{job.status === 'running' ? job.detail ?? 'Rendering…' : job.status === 'done' ? 'Export complete' : job.status === 'failed' ? job.error : job.status}</div>
            <div className="modal-actions">
              {job.status === 'running' || job.status === 'queued' ? (
                <button className="btn ghost" onClick={() => window.vanta.cancelJob(job.id)}>Cancel export</button>
              ) : (
                <>
                  {job.status === 'done' && output && <button className="btn ghost" onClick={() => window.vanta.reveal(output)}><Icon name="folder" /> Show in Finder</button>}
                  <button className="btn primary" onClick={() => { setJobId(null); setOutput(null); close() }}>Done</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
