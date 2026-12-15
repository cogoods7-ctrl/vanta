// AI panel: chat editing, one-click tools, highlight finder and scene search — all on-device.
import { useEffect, useRef, useState } from 'react'
import type { Highlight } from '@shared/highlights'
import { findAsset, newMediaClip } from '@shared/model'
import { describeOp } from '@shared/ops'
import { applyOps } from '@shared/ops'
import { useStore } from '../store'
import { type ChatMessage, ask, highlights, runOps } from '../ai/assistant'
import { DEFAULT_SILENCE, type SilenceSettings, reframeAll, removeFillers, removeSilences } from '../ai/tools'
import { type SceneHit, searchScenes } from '../ai/scenes'
import { CLIP_MODEL, LLM_MODEL } from '../ai/models'
import { formatTime } from '../actions'
import { previewEngine } from './Preview'
import { Slider } from './Inspector'
import { Icon } from './Icon'
import { AutoEditCards, BrollCard, CreateTab } from './AiCreate'

type Tab = 'chat' | 'tools' | 'create' | 'search'
const S = useStore.getState

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const report = (e: unknown): void => {
  if (errMsg(e) !== 'Cancelled') S().notify(errMsg(e), 'error')
}

function seek(t: number, play = false): void {
  const st = S()
  st.setPlaying(false)
  st.setPlayhead(t)
  previewEngine?.seek(t)
  if (play) st.setPlaying(true)
}

export function AiPanel() {
  const [tab, setTab] = useState<Tab>('chat')
  return (
    <div className="panel ai-panel">
      <div className="panel-head">
        <h3>AI</h3>
        <div className="seg">
          {(['chat', 'tools', 'create', 'search'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'chat' ? 'Chat' : t === 'tools' ? 'Edit' : t === 'create' ? 'Create' : 'Search'}
            </button>
          ))}
        </div>
      </div>
      {tab === 'chat' && <Chat />}
      {tab === 'tools' && <Tools />}
      {tab === 'create' && <CreateTab />}
      {tab === 'search' && <SceneSearch />}
    </div>
  )
}

// ---------------------------------------------------------------- chat

const SUGGESTIONS = ['Remove the pauses', 'Add bold captions', 'Make it vertical', 'Find the best 30 seconds', 'Cut the first 2 seconds', 'Cut out the ums']

// Kept outside the component so the conversation survives switching tabs.
let chatLog: ChatMessage[] = []

function Chat() {
  const [log, setLog] = useState<ChatMessage[]>(chatLog)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const hasClips = useStore((s) => s.project.clips.length > 0)
  useEffect(() => {
    chatLog = log
    end.current?.scrollIntoView({ block: 'end' })
  }, [log])

  const send = async (text: string): Promise<void> => {
    const msg = text.trim()
    if (!msg || busy) return
    setInput('')
    const history = [...log, { role: 'user' as const, text: msg }]
    setLog(history)
    setBusy(true)
    try {
      const reply = await ask(msg, log)
      setLog([...history, reply])
      if (reply.ops?.length && !reply.pending) {
        const found = await runOps(reply.ops)
        if (found) setLog([...history, { ...reply, highlights: found, text: found.length ? `${reply.text}\nHere are the strongest moments:` : 'I couldn’t find a clear highlight — is there speech in the video?' }])
      }
    } catch (e) {
      if (errMsg(e) !== 'Cancelled') setLog([...history, { role: 'assistant', text: `Something went wrong: ${errMsg(e)}`, error: true }])
    } finally {
      setBusy(false)
    }
  }

  const apply = async (i: number): Promise<void> => {
    const m = log[i]
    if (!m.ops || busy) return
    setBusy(true)
    const next = log.map((x, k) => (k === i ? { ...x, pending: false, text: 'Done.' } : x))
    setLog(next)
    try {
      const found = await runOps(m.ops)
      if (found) setLog(next.map((x, k) => (k === i ? { ...x, highlights: found, text: 'Here are the strongest moments:' } : x)))
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  const dismiss = (i: number): void => setLog(log.map((x, k) => (k === i ? { ...x, pending: false, ops: [], text: 'OK, left as is.' } : x)))

  return (
    <div className="chat">
      <div className="chat-log">
        {!log.length && (
          <div className="chat-empty">
            <Icon name="sparkle" size={22} />
            <p>Tell Vanta what to do with your video. Everything runs on your Mac.</p>
            <p className="dim small">Common edits are instant. Anything unusual goes to a local language model ({(LLM_MODEL.sizeMB / 1000).toFixed(1)} GB, downloaded once) that suggests edits for you to apply — it can take a minute or two on older Macs.</p>
          </div>
        )}
        {log.map((m, i) => (
          <div key={i} className={`msg ${m.role} ${m.error ? 'error' : ''}`}>
            {m.text}
            {!!m.ops?.length && (
              <div className="ops">
                {m.ops.map((o, k) => <span key={k} className="op-chip">{describeOp(o)}</span>)}
              </div>
            )}
            {m.pending && (
              <div className="row" style={{ margin: '8px 0 0' }}>
                <button className="btn small accent" disabled={busy} onClick={() => apply(i)}><Icon name="check" size={12} /> Apply</button>
                <button className="btn small" disabled={busy} onClick={() => dismiss(i)}>Dismiss</button>
              </div>
            )}
            {m.highlights && <HighlightList items={m.highlights} />}
          </div>
        ))}
        {busy && <div className="msg assistant"><span className="spinner" /> Working…</div>}
        <div ref={end} />
      </div>
      {!log.length && (
        <div className="suggestions">
          {SUGGESTIONS.map((s) => <button key={s} className="suggestion" disabled={!hasClips || busy} onClick={() => send(s)}>{s}</button>)}
        </div>
      )}
      <div className="chat-input">
        <textarea
          className="input"
          placeholder={hasClips ? 'e.g. “cut 0:04 to 0:07 and add karaoke captions”' : 'Add a video first'}
          value={input}
          disabled={!hasClips}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void send(input)
            }
          }}
        />
        <button className="btn accent icon-only" disabled={!input.trim() || busy} onClick={() => send(input)} title="Send"><Icon name="send" /></button>
      </div>
    </div>
  )
}

function HighlightList({ items }: { items: Highlight[] }) {
  const keep = (h: Highlight): void => {
    S().commit((p) => applyOps(p, [{ op: 'keep_only', ranges: [{ start: h.start, end: h.end }] }]).project)
    seek(0)
    S().notify(`Kept ${Math.round(h.end - h.start)}s highlight`)
  }
  return (
    <div className="highlights">
      {items.map((h, i) => (
        <div key={i} className="highlight">
          <div className="highlight-head">
            <span className="mono small">{formatTime(h.start)}–{formatTime(h.end)} · {Math.round(h.end - h.start)}s</span>
          </div>
          <div className="highlight-title">“{h.title}”</div>
          {!!h.reasons.length && <div className="dim small">{h.reasons.slice(0, 3).join(' · ')}</div>}
          <div className="row" style={{ margin: '6px 0 0' }}>
            <button className="btn small" onClick={() => seek(h.start, true)}><Icon name="play" size={12} /> Preview</button>
            <button className="btn small accent" onClick={() => keep(h)}><Icon name="scissors" size={12} /> Keep only this</button>
          </div>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- tools

type Busy = null | 'silence' | 'fillers' | 'reframe' | 'highlights'

function Tools() {
  const hasClips = useStore((s) => s.project.clips.some((c) => c.kind === 'media'))
  const portrait = useStore((s) => s.project.settings.height > s.project.settings.width)
  const [busy, setBusy] = useState<Busy>(null)
  const [silence, setSilence] = useState<SilenceSettings>(DEFAULT_SILENCE)
  const [advanced, setAdvanced] = useState(false)
  const [length, setLength] = useState(30)
  const [found, setFound] = useState<Highlight[] | null>(null)

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(kind)
    try {
      await fn()
    } catch (e) {
      report(e)
    } finally {
      setBusy(null)
    }
  }
  const spin = (k: Busy, icon: string) => (busy === k ? <span className="spinner" /> : <Icon name={icon} />)

  return (
    <div className="panel-scroll">
      {!hasClips && <p className="dim small" style={{ padding: '0 14px' }}>Add a video to the timeline to use these.</p>}

      <div className="ai-card">
        <h5><Icon name="sparkle" /> Find highlights</h5>
        <p>Scores every moment of speech for hooks, questions, pace and energy and suggests the best clips.</p>
        <div className="row">
          <select className="input" value={length} onChange={(e) => setLength(Number(e.target.value))}>
            {[15, 30, 45, 60, 90].map((s) => <option key={s} value={s}>{s} seconds</option>)}
          </select>
          <button className="btn accent" disabled={!hasClips || !!busy} onClick={() => run('highlights', async () => setFound(await highlights(length)))}>
            {spin('highlights', 'search')} Find
          </button>
        </div>
        {found && (found.length ? <HighlightList items={found} /> : <p className="small">No clear highlight found — try a shorter length.</p>)}
      </div>

      <div className="ai-card">
        <h5><Icon name="scissors" /> Remove pauses</h5>
        <p>Cuts dead air between sentences across every track. Runs locally with ffmpeg — a few seconds per minute of video.</p>
        <button className="link small" onClick={() => setAdvanced(!advanced)}>{advanced ? 'Hide settings' : 'Settings'}</button>
        {advanced && (
          <>
            <Slider label="Quieter than" value={silence.noiseDb} min={-60} max={-20} step={1} onChange={(v) => setSilence({ ...silence, noiseDb: v })} format={(v) => `${v} dB`} />
            <Slider label="Longer than" value={silence.minDuration} min={0.2} max={2} step={0.05} onChange={(v) => setSilence({ ...silence, minDuration: v })} format={(v) => `${v.toFixed(2)}s`} />
            <Slider label="Keep padding" value={silence.padding} min={0} max={0.4} step={0.02} onChange={(v) => setSilence({ ...silence, padding: v })} format={(v) => `${v.toFixed(2)}s`} />
          </>
        )}
        <button className="btn accent" disabled={!hasClips || !!busy} onClick={() => run('silence', () => removeSilences(silence))}>
          {spin('silence', 'sparkle')} Remove pauses
        </button>
      </div>

      <div className="ai-card">
        <h5><Icon name="mic" /> Remove filler words</h5>
        <p>Cuts “um”, “uh”, “like”, “you know” and hesitations. Transcribes first if needed.</p>
        <button className="btn accent" disabled={!hasClips || !!busy} onClick={() => run('fillers', removeFillers)}>
          {spin('fillers', 'sparkle')} Remove fillers
        </button>
      </div>

      <div className="ai-card">
        <h5><Icon name="frame" /> Auto-reframe</h5>
        <p>Finds faces in wide footage and keeps them centred in the {portrait ? 'vertical' : 'current'} frame, panning smoothly.</p>
        <button className="btn accent" disabled={!hasClips || !!busy} onClick={() => run('reframe', reframeAll)}>
          {spin('reframe', 'sparkle')} Reframe clips
        </button>
      </div>
      <AutoEditCards disabled={!hasClips || !!busy} />
    </div>
  )
}

// ---------------------------------------------------------------- scene search

let lastSearch: { q: string; hits: SceneHit[] } = { q: '', hits: [] }

function SceneSearch() {
  const hasVideo = useStore((s) => s.project.assets.some((a) => a.kind === 'video'))
  const [q, setQ] = useState(lastSearch.q)
  const [hits, setHits] = useState<SceneHit[]>(lastSearch.hits)
  const [busy, setBusy] = useState(false)

  const search = async (): Promise<void> => {
    if (!q.trim() || busy) return
    setBusy(true)
    try {
      const h = await searchScenes(q)
      lastSearch = { q, hits: h }
      setHits(h)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }

  const insert = (h: SceneHit): void => {
    const p = S().project
    const a = findAsset(p, h.assetId)
    const main = p.tracks.find((t) => t.id === 'video-1') ?? p.tracks.find((t) => t.kind === 'video')
    if (!a || !main) return
    const at = S().playhead
    const c = newMediaClip(a, main.id, at)
    c.in = Math.max(0, h.t - 1)
    c.out = Math.min(a.duration, h.t + 4)
    S().commit((q) => ({ ...q, clips: [...q.clips.filter((x) => !(x.trackId === main.id && x.start < at + (c.out - c.in) && x.start + (x.out - x.in) / x.speed > at)), c] }))
    S().notify('Inserted the shot at the playhead')
  }

  return (
    <div className="panel-scroll">
      <div className="ai-card">
        <h5><Icon name="search" /> Find a shot</h5>
        <p>Describe what you’re looking for — “close-up of hands”, “sunset over water”, “someone laughing”. The first search looks through your videos once ({CLIP_MODEL.sizeMB} MB model, downloaded once).</p>
        <div className="row">
          <input
            className="input"
            placeholder="Describe a moment…"
            value={q}
            disabled={!hasVideo}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') void search()
            }}
          />
          <button className="btn accent" disabled={!hasVideo || busy || !q.trim()} onClick={search}>
            {busy ? <span className="spinner" /> : <Icon name="search" />}
          </button>
        </div>
        {!hasVideo && <p className="small">Import a video first.</p>}
      </div>
      <BrollCard />
      {hits.map((h, i) => (
        <div key={`${h.assetId}-${h.t}-${i}`} className="hit" onClick={() => (h.timeline !== undefined ? seek(h.timeline) : insert(h))}>
          {h.thumb ? <img src={h.thumb} alt="" /> : <div className="thumb-ph" />}
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="ellipsis small">{h.assetName}</div>
            <div className="mono small dim">{formatTime(h.t)} in source</div>
          </div>
          <span className="small dim">{h.timeline !== undefined ? 'Jump' : 'Insert'}</span>
        </div>
      ))}
    </div>
  )
}
