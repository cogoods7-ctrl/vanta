import { useEffect, useMemo, useRef, useState } from 'react'
import type { CaptionPreset, CaptionSettings } from '@shared/model'
import { type TimelineWord, removeRanges, timelineWords, wordCutRanges } from '@shared/timeline'
import { useStore } from '../store'
import { transcribeProject, translateProject } from '../ai/transcribe'
import { WHISPER_MODEL } from '../ai/models'
import { previewEngine } from './Preview'
import { Slider } from './Inspector'
import { Icon } from './Icon'

const PRESETS: { id: CaptionPreset; label: string; sample: React.ReactNode }[] = [
  { id: 'bold-pop', label: 'Bold pop', sample: <span style={{ fontWeight: 900 }}>THIS IS <span style={{ color: '#ffd400' }}>HOW</span></span> },
  { id: 'karaoke', label: 'Karaoke', sample: <span style={{ fontWeight: 900 }}><span style={{ color: '#ffd400' }}>THIS IS</span> HOW</span> },
  { id: 'clean', label: 'Clean box', sample: <span style={{ fontWeight: 700, background: 'rgba(0,0,0,.8)', padding: '2px 6px' }}>This is how</span> },
  { id: 'minimal', label: 'Minimal', sample: <span style={{ fontWeight: 600, textShadow: '0 2px 4px #000' }}>this is how</span> }
]

export const LANGUAGES: [string, string][] = [
  ['', 'Auto-detect'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'],
  ['pt', 'Portuguese'], ['nl', 'Dutch'], ['hi', 'Hindi'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['ar', 'Arabic']
]

export function CaptionsPanel() {
  const project = useStore((s) => s.project)
  const playhead = useStore((s) => s.playhead)
  const captions = project.captions
  const [busy, setBusy] = useState(false)
  const [language, setLanguage] = useState('')
  const [sel, setSel] = useState<[number, number] | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const anchor = useRef<number | null>(null)
  const words = useMemo(() => timelineWords(project), [project])
  const mediaClips = project.clips.filter((c) => c.kind === 'media')
  const needs = project.assets.filter((a) => mediaClips.some((c) => c.assetId === a.id) && a.hasAudio && a.kind !== 'image' && !a.transcript)
  const hasTranscript = project.assets.some((a) => a.transcript)
  const hasTranslation = project.assets.some((a) => a.translation)
  const needsTranslation = hasTranslation && project.assets.some((a) => mediaClips.some((c) => c.assetId === a.id) && a.hasAudio && a.kind !== 'image' && !a.translation)

  const set = (patch: Partial<CaptionSettings>, key?: string): void =>
    useStore.getState().commit((p) => ({ ...p, captions: { ...p.captions, ...patch } }), key ? { coalesce: `cap:${key}` } : undefined)

  const transcribe = async (): Promise<void> => {
    setBusy(true)
    try {
      await transcribeProject(language || undefined)
      if (!useStore.getState().project.captions.enabled) set({ enabled: true })
    } catch (e) {
      if ((e as Error).message !== 'Cancelled') useStore.getState().notify(`Transcription failed: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const translate = async (): Promise<void> => {
    setBusy(true)
    try {
      await translateProject(language || undefined)
    } catch (e) {
      if ((e as Error).message !== 'Cancelled') useStore.getState().notify(`Translation failed: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const seek = (t: number): void => {
    const st = useStore.getState()
    st.setPlaying(false)
    st.setPlayhead(t + 0.01)
    previewEngine?.seek(t + 0.01)
  }

  const deleteWords = (list: TimelineWord[]): void => {
    if (!list.length) return
    const ranges = wordCutRanges(list, words)
    useStore.getState().commit((p) => removeRanges(p, ranges))
    setSel(null)
    useStore.getState().notify(`Cut ${list.length} word${list.length > 1 ? 's' : ''}`)
  }

  const renameWord = (w: TimelineWord, text: string): void => {
    const t = text.trim()
    setEditing(null)
    if (!t || t === w.text) return
    useStore.getState().commit((p) => ({
      ...p,
      assets: p.assets.map((a) =>
        a.id === w.assetId && a.transcript
          ? { ...a, transcript: { ...a.transcript, words: a.transcript.words.map((x, i) => (i === w.index ? { ...x, text: t, filler: false } : x)) } }
          : a
      )
    }))
  }

  // Backspace/Delete removes the selected words from the video.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!sel || editing !== null) return
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        e.stopImmediatePropagation()
        deleteWords(words.slice(sel[0], sel[1] + 1))
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const fillers = words.filter((w) => w.filler)
  const current = words.findIndex((w) => playhead >= w.tStart && playhead < w.tEnd)

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Captions</h3>
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" checked={captions.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Show
        </label>
      </div>

      {(needs.length > 0 || !hasTranscript) && (
        <div className="ai-card">
          <h5><Icon name="mic" /> Transcribe speech</h5>
          <p>Runs on your Mac with Whisper. First use downloads the model ({WHISPER_MODEL.sizeMB} MB). Roughly 1–2 minutes per 5 minutes of audio on a dual-core Mac.</p>
          <div className="row">
            <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {LANGUAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <button className="btn accent" disabled={busy || !mediaClips.length} onClick={transcribe}>
              {busy ? <span className="spinner" /> : <Icon name="sparkle" />} {busy ? 'Working…' : 'Transcribe'}
            </button>
          </div>
          {!mediaClips.length && <p className="small">Add a video to the timeline first.</p>}
        </div>
      )}

      <div className="section">
        <h4>Style</h4>
        <div className="preset-grid">
          {PRESETS.map((p) => (
            <button key={p.id} className={`cap-preset ${captions.preset === p.id ? 'on' : ''}`} onClick={() => set({ preset: p.id, enabled: true })} title={p.label}>
              {p.sample}
            </button>
          ))}
        </div>
        <div className="row">
          <select className="input" value={captions.font} onChange={(e) => set({ font: e.target.value })}>
            {['Inter', 'Montserrat', 'Poppins'].map((f) => <option key={f}>{f}</option>)}
          </select>
          <button className={`btn small ${captions.uppercase ? 'on' : ''}`} onClick={() => set({ uppercase: !captions.uppercase })}>AA</button>
        </div>
        <div className="row colors">
          <label>Text <input type="color" value={captions.color} onChange={(e) => set({ color: e.target.value }, 'color')} /></label>
          <label>Highlight <input type="color" value={captions.highlight} onChange={(e) => set({ highlight: e.target.value }, 'hl')} /></label>
          <label>Outline <input type="color" value={captions.stroke} onChange={(e) => set({ stroke: e.target.value }, 'stroke')} /></label>
        </div>
        <Slider label="Size" value={captions.size} min={40} max={140} step={1} onChange={(v) => set({ size: v }, 'size')} format={(v) => `${v}`} />
        <Slider label="Position" value={captions.position} min={0.1} max={0.92} onChange={(v) => set({ position: v }, 'pos')} format={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="Words" value={captions.wordsPerLine} min={1} max={8} step={1} onChange={(v) => set({ wordsPerLine: v }, 'wpl')} format={(v) => `${v}`} />
        <label className="check"><input type="checkbox" checked={captions.hideFillers} onChange={(e) => set({ hideFillers: e.target.checked })} /> Hide filler words in captions</label>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <label className="check"><input type="checkbox" checked={!!captions.emphasis} onChange={(e) => set({ emphasis: e.target.checked })} /> Colour key words</label>
          {captions.emphasis && <input type="color" value={captions.emphasisColor ?? '#4ade80'} onChange={(e) => set({ emphasisColor: e.target.value }, 'emph')} title="Key word colour" />}
        </div>
        {hasTranscript && (
          <div className="row" style={{ justifyContent: 'space-between' }}>
            {hasTranslation ? (
              <label className="check"><input type="checkbox" checked={!!captions.useTranslation} onChange={(e) => set({ useTranslation: e.target.checked })} /> Show English translation</label>
            ) : (
              <span className="small dim">Speech isn’t in English?</span>
            )}
            {(!hasTranslation || needsTranslation) && (
              <button className="btn small" disabled={busy} onClick={translate}>{busy ? <span className="spinner" /> : <Icon name="globe" size={12} />} Translate to English</button>
            )}
          </div>
        )}
      </div>

      {words.length > 0 && (
        <div className="section">
          <div className="row" style={{ padding: '0 14px', justifyContent: 'space-between' }}>
            <h4 style={{ margin: 0 }}>Transcript</h4>
            <div className="row" style={{ margin: 0 }}>
              {sel && <button className="btn small" onClick={() => deleteWords(words.slice(sel[0], sel[1] + 1))}><Icon name="scissors" size={14} /> Cut {sel[1] - sel[0] + 1}</button>}
              {fillers.length > 0 && <button className="btn small" onClick={() => deleteWords(fillers)} title="Cut every filler word from the video">Cut {fillers.length} fillers</button>}
            </div>
          </div>
          <p className="dim small" style={{ padding: '0 14px', margin: '6px 0 0' }}>Click a word to jump. Shift-click to select a range, then ⌫ to cut it from the video. Double-click to fix a word.</p>
          <div className="transcript">
            {words.map((w, i) => {
              const selected = sel && i >= sel[0] && i <= sel[1]
              if (editing === i)
                return (
                  <input
                    key={i}
                    className="input word-edit"
                    autoFocus
                    defaultValue={w.text}
                    onBlur={(e) => renameWord(w, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') renameWord(w, (e.target as HTMLInputElement).value)
                      if (e.key === 'Escape') setEditing(null)
                    }}
                  />
                )
              return (
                <span key={i}>
                  <span
                    className={`word ${i === current ? 'current' : ''} ${selected ? 'sel' : ''} ${w.filler ? 'filler' : ''}`}
                    onMouseDown={(e) => {
                      if (e.shiftKey && anchor.current !== null) {
                        setSel([Math.min(anchor.current, i), Math.max(anchor.current, i)])
                      } else {
                        anchor.current = i
                        setSel(e.metaKey ? [i, i] : null)
                        seek(w.tStart)
                      }
                    }}
                    onDoubleClick={() => setEditing(i)}
                  >
                    {w.text}
                  </span>{' '}
                </span>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
