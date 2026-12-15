// App chrome: top bar, job tray, toasts and the export dialog.
import { useEffect, useState } from 'react'
import type { ExportQuality } from '@shared/ipc'
import { ASPECT_PRESETS, type AspectKey, type Project, clipEnd, projectDuration } from '@shared/model'
import { FORMAT_INFO, type OutputFormat } from '@shared/render'
import { subtitleCues, toSrt, toVtt } from '@shared/captions'
import { preparePictures } from '../engine/exportPrep'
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

const QUALITIES: { id: ExportQuality; label: string; mbps: number }[] = [
  { id: 'high', label: 'High', mbps: 16 },
  { id: 'standard', label: 'Standard', mbps: 10 },
  { id: 'small', label: 'Small', mbps: 5 }
]

type Res = 'project' | '720' | '1080' | '1440' | '2160'
type RangeKind = 'all' | 'selection' | 'custom'

interface Preset {
  id: string
  label: string
  note: string
  format: OutputFormat
  res?: Res
  fps?: number
  quality?: ExportQuality
}

const PRESETS: Preset[] = [
  { id: 'reels', label: 'Reels / TikTok', note: '1080p · H.264 · high', format: 'mp4-h264', res: '1080', quality: 'high' },
  { id: 'youtube', label: 'YouTube', note: '1080p · H.264 · high', format: 'mp4-h264', res: '1080', quality: 'high' },
  { id: '4k', label: '4K', note: '2160p · HEVC', format: 'mp4-hevc', res: '2160', quality: 'high' },
  { id: '60', label: '60 fps', note: 'Smooth motion', format: 'mp4-h264', fps: 60, quality: 'high' },
  { id: 'small', label: 'Small file', note: 'HEVC · standard', format: 'mp4-hevc', quality: 'standard' },
  { id: 'prores', label: 'ProRes', note: 'For further editing', format: 'mov-prores' },
  { id: 'gif', label: 'GIF', note: '480 px · 15 fps', format: 'gif' },
  { id: 'audio', label: 'Audio only', note: 'M4A', format: 'm4a' },
  { id: 'still', label: 'Still frame', note: 'PNG at playhead', format: 'png' }
]

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** The project at another size or aspect. Text and positions are relative, so they follow. */
export function retarget(p: Project, opts: { res: Res; fps?: number; aspect?: AspectKey }): Project {
  let { width, height } = p.settings
  let clips = p.clips
  if (opts.aspect) {
    const a = ASPECT_PRESETS[opts.aspect]
    if (a.width / a.height !== width / height) {
      width = a.width
      height = a.height
      // Media on the main track fills the new frame; auto-reframe keeps faces in it.
      const main = [...p.tracks].reverse().find((t) => t.kind === 'video')
      clips = clips.map((c) => (c.trackId === main?.id && c.kind === 'media' ? { ...c, fit: 'fill' as const } : c))
    }
  }
  if (opts.res !== 'project') {
    const short = Number(opts.res)
    const k = short / Math.min(width, height)
    width = even(width * k)
    height = even(height * k)
  }
  return { ...p, clips, settings: { ...p.settings, width, height, fps: opts.fps ?? p.settings.fps } }
}

function safeName(p: Project): string {
  return p.name.replace(/[^\w\- ]+/g, '').trim() || 'vanta-export'
}

export function ExportDialog() {
  const open = useStore((s) => s.exportOpen)
  const project = useStore((s) => s.project)
  const selection = useStore((s) => s.selection)
  const playhead = useStore((s) => s.playhead)
  const jobs = useStore((s) => s.jobs)
  const [preset, setPreset] = useState('reels')
  const [format, setFormat] = useState<OutputFormat>('mp4-h264')
  const [quality, setQuality] = useState<ExportQuality>('high')
  const [res, setRes] = useState<Res>('1080')
  const [fps, setFps] = useState<number | null>(null)
  const [rangeKind, setRangeKind] = useState<RangeKind>('all')
  const [custom, setCustom] = useState<[number, number]>([0, 0])
  const [extra, setExtra] = useState<AspectKey[]>([])
  const [started, setStarted] = useState<{ id: string; output: string; label: string }[]>([])
  const [busy, setBusy] = useState(false)
  if (!open) return null

  const duration = projectDuration(project)
  const info = FORMAT_INFO[format]
  const sel = project.clips.filter((c) => selection.includes(c.id))
  const range: [number, number] | undefined =
    format === 'png'
      ? [playhead, Math.min(duration, playhead + 1 / project.settings.fps)]
      : rangeKind === 'selection' && sel.length
        ? [Math.min(...sel.map((c) => c.start)), Math.max(...sel.map(clipEnd))]
        : rangeKind === 'custom' && custom[1] > custom[0]
          ? custom
          : undefined
  const len = range ? range[1] - range[0] : duration
  const target = retarget(project, { res: info.video ? res : 'project', fps: fps ?? undefined })
  const { width, height } = target.settings
  const projAspect = (Object.keys(ASPECT_PRESETS) as AspectKey[]).find((k) => ASPECT_PRESETS[k].width / ASPECT_PRESETS[k].height === project.settings.width / project.settings.height)
  const mbps = QUALITIES.find((q) => q.id === quality)!.mbps * (width * height > 2.5e6 ? 2.5 : 1) * (target.settings.fps > 30 ? 1.5 : 1)
  const sizeMb =
    format === 'm4a' ? (0.192 * len) / 8 : format === 'wav' ? (1.536 * len) / 8 : format === 'mov-prores' ? (147 * (width * height) / 2.07e6 * len) / 8 : format === 'gif' ? len * 0.6 : format === 'png' ? 2 : ((format === 'mp4-hevc' ? mbps * 0.6 : mbps) * len) / 8
  const cues = subtitleCues(project, range)

  const applyPreset = (pr: Preset): void => {
    setPreset(pr.id)
    setFormat(pr.format)
    if (pr.res) setRes(pr.res)
    setFps(pr.fps ?? null)
    if (pr.quality) setQuality(pr.quality)
  }

  const close = (): void => {
    useStore.getState().set({ exportOpen: false })
    setStarted([])
  }

  const start = async (): Promise<void> => {
    setBusy(true)
    try {
      const base = useStore.getState().project
      const name = safeName(base) + (format === 'png' ? `-${Math.round(playhead * 10) / 10}s` : '')
      const out = await window.vanta.pickExportPath(name, info.ext)
      if (!out) return
      const variants: { aspect?: AspectKey; output: string; label: string }[] = [{ output: out, label: base.name }]
      if (info.video && format !== 'png') {
        for (const a of extra) {
          if (a === projAspect) continue
          variants.push({ aspect: a, output: out.replace(/(\.\w+)$/, ` ${a.replace(':', 'x')}$1`), label: `${base.name} · ${a}` })
        }
      }
      const jobsStarted: typeof started = []
      for (const v of variants) {
        const p = retarget(base, { res: info.video ? res : 'project', fps: fps ?? undefined, aspect: v.aspect })
        const pics = info.video ? await preparePictures(p) : { overlays: {}, masks: {} }
        const id = await window.vanta.exportProject(p, {
          output: v.output,
          quality,
          format,
          range,
          overlays: pics.overlays,
          masks: pics.masks,
          gif: format === 'gif' ? { width: 480, fps: 15 } : undefined,
          title: `Export ${v.label}`
        })
        jobsStarted.push({ id, output: v.output, label: v.label })
      }
      setStarted(jobsStarted)
    } catch (e) {
      useStore.getState().notify(`Export failed: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveSubs = async (kind: 'srt' | 'vtt'): Promise<void> => {
    const text = kind === 'srt' ? toSrt(cues) : toVtt(cues)
    const path = await window.vanta.saveText(safeName(project), kind, text)
    if (path) useStore.getState().notify(`Saved ${kind.toUpperCase()} captions`)
  }

  const allDone = started.length > 0 && started.every((s) => jobs[s.id]?.status === 'done' || jobs[s.id]?.status === 'failed' || jobs[s.id]?.status === 'cancelled')

  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal modal-wide">
        <div className="modal-head">
          <h3>Export</h3>
          <button className="icon-btn" onClick={close}><Icon name="close" /></button>
        </div>
        {!started.length && (
          <>
            <div className="preset-grid">
              {PRESETS.map((pr) => (
                <button key={pr.id} className={`preset ${preset === pr.id ? 'on' : ''}`} onClick={() => applyPreset(pr)}>
                  <span>{pr.label}</span>
                  <span className="dim small">{pr.note}</span>
                </button>
              ))}
            </div>
            <div className="form-grid">
              <label>Format</label>
              <select value={format} onChange={(e) => { setFormat(e.target.value as OutputFormat); setPreset('') }}>
                {(Object.keys(FORMAT_INFO) as OutputFormat[]).map((f) => <option key={f} value={f}>{FORMAT_INFO[f].label}</option>)}
              </select>
              {info.video && format !== 'gif' && (
                <>
                  <label>Resolution</label>
                  <select value={res} onChange={(e) => { setRes(e.target.value as Res); setPreset('') }}>
                    <option value="project">Project ({project.settings.width}×{project.settings.height})</option>
                    <option value="720">720p</option>
                    <option value="1080">1080p</option>
                    <option value="1440">1440p</option>
                    <option value="2160">4K (2160p)</option>
                  </select>
                  {format !== 'png' && (
                    <>
                      <label>Frame rate</label>
                      <select value={fps ?? ''} onChange={(e) => { setFps(e.target.value ? Number(e.target.value) : null); setPreset('') }}>
                        <option value="">Project ({project.settings.fps} fps)</option>
                        {[24, 25, 30, 50, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
                      </select>
                    </>
                  )}
                </>
              )}
              {(format === 'mp4-h264' || format === 'mp4-hevc') && (
                <>
                  <label>Quality</label>
                  <div className="seg">
                    {QUALITIES.map((q) => (
                      <button key={q.id} className={quality === q.id ? 'on' : ''} onClick={() => { setQuality(q.id); setPreset('') }}>{q.label}</button>
                    ))}
                  </div>
                </>
              )}
              {format !== 'png' && (
                <>
                  <label>Range</label>
                  <div className="seg">
                    <button className={rangeKind === 'all' ? 'on' : ''} onClick={() => setRangeKind('all')}>Whole video</button>
                    <button className={rangeKind === 'selection' ? 'on' : ''} disabled={!sel.length} onClick={() => setRangeKind('selection')}>Selected clips</button>
                    <button className={rangeKind === 'custom' ? 'on' : ''} onClick={() => { setRangeKind('custom'); if (custom[1] <= custom[0]) setCustom([playhead, duration]) }}>Custom</button>
                  </div>
                  {rangeKind === 'custom' && (
                    <>
                      <span />
                      <div className="range-inputs">
                        <input type="number" min={0} max={duration} step={0.1} value={Math.round(custom[0] * 10) / 10} onChange={(e) => setCustom([Number(e.target.value), custom[1]])} />
                        <span className="dim">to</span>
                        <input type="number" min={0} max={duration} step={0.1} value={Math.round(custom[1] * 10) / 10} onChange={(e) => setCustom([custom[0], Number(e.target.value)])} />
                        <span className="dim small">seconds</span>
                      </div>
                    </>
                  )}
                </>
              )}
              {info.video && format !== 'png' && (
                <>
                  <label>Also export</label>
                  <div className="checks">
                    {(Object.keys(ASPECT_PRESETS) as AspectKey[]).filter((a) => a !== projAspect).map((a) => (
                      <label key={a} className="check">
                        <input type="checkbox" checked={extra.includes(a)} onChange={(e) => setExtra(e.target.checked ? [...extra, a] : extra.filter((x) => x !== a))} />
                        {ASPECT_PRESETS[a].label}
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="export-summary mono small">
              {info.video && <span>{format === 'gif' ? '480 px' : `${width}×${height}`}</span>}
              {info.video && format !== 'png' && <span>{format === 'gif' ? 15 : target.settings.fps} fps</span>}
              <span>{info.label}</span>
              {format !== 'png' && <span>{formatTime(len, project.settings.fps)}</span>}
              <span>≈ {sizeMb < 1 ? '<1' : Math.round(sizeMb)} MB{extra.length && info.video && format !== 'png' ? ' each' : ''}</span>
            </div>
            <div className="modal-actions">
              <div className="subs">
                <span className="dim small">Captions file</span>
                <button className="btn ghost small" disabled={!cues.length} title={cues.length ? '' : 'Transcribe first to export captions'} onClick={() => saveSubs('srt')}>SRT</button>
                <button className="btn ghost small" disabled={!cues.length} onClick={() => saveSubs('vtt')}>VTT</button>
              </div>
              <div className="grow" />
              <button className="btn ghost" onClick={close}>Cancel</button>
              <button className="btn primary" disabled={busy || len <= 0} onClick={start}><Icon name="export" /> {busy ? 'Preparing…' : 'Export'}</button>
            </div>
          </>
        )}
        {started.length > 0 && (
          <div className="export-progress">
            {started.map((s) => {
              const job = jobs[s.id]
              const pct = Math.round((job?.progress ?? 0) * 100)
              return (
                <div key={s.id} className="export-row">
                  <div className="export-row-head">
                    <span className="ellipsis">{s.label}</span>
                    <span className="mono">{job?.status === 'done' ? 'Done' : job?.status === 'failed' ? 'Failed' : `${pct}%`}</span>
                  </div>
                  <div className="job-bar large"><div style={{ width: `${pct}%` }} /></div>
                  {job?.status === 'failed' && <div className="job-error small">{job.error?.slice(0, 300)}</div>}
                  {job?.status === 'done' && (
                    <div className="row-actions">
                      <button className="btn ghost small" onClick={() => window.vanta.reveal(s.output)}><Icon name="folder" /> Show in Finder</button>
                      <button className="btn ghost small" onClick={() => window.vanta.share(s.output)}><Icon name="share" /> Share</button>
                    </div>
                  )}
                  {(job?.status === 'running' || job?.status === 'queued') && <button className="link small" onClick={() => cancelJob(s.id)}>Cancel</button>}
                </div>
              )
            })}
            <p className="dim small">{allDone ? 'All exports finished.' : 'You can close this and keep editing — exports continue in the background (see the task tray).'}</p>
            <div className="modal-actions">
              <div className="grow" />
              <button className="btn primary" onClick={close}>{allDone ? 'Done' : 'Keep editing'}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
