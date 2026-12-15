// AI panel sections added in v0.3: auto-edit cards (punch-ins, emoji, beat sync), the "Create"
// tab (several Reels from one video, cover picker, post copy) and B-roll suggestions.
import { useState } from 'react'
import type { Highlight } from '@shared/highlights'
import type { PostCopy } from '@shared/writer'
import { DEFAULT_PUNCH, type PunchInOptions } from '@shared/autoedit'
import { useStore } from '../store'
import { autoEmoji, montageToBeat, punchIns, removePunchIns, snapToBeats } from '../ai/autoedit'
import { exportReels, findReels } from '../ai/reels'
import { type CoverCandidate, exportCover, findCovers } from '../ai/cover'
import { modelCopy, quickCopy } from '../ai/writer'
import { type BrollSuggestion, insertBroll, suggestBroll } from '../ai/broll'
import { LLM_MODEL } from '../ai/models'
import { formatTime } from '../actions'
import { previewEngine } from './Preview'
import { Slider } from './controls'
import { Icon } from './Icon'

const S = useStore.getState
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function seek(t: number, play = false): void {
  const st = S()
  st.setPlaying(false)
  st.setPlayhead(t)
  previewEngine?.seek(t)
  if (play) st.setPlaying(true)
}

/** Run an async action with a busy flag and error toast. */
function useRunner<K extends string>() {
  const [busy, setBusy] = useState<K | null>(null)
  const run = async (k: K, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(k)
    try {
      await fn()
    } catch (e) {
      if (errMsg(e) !== 'Cancelled') S().notify(errMsg(e), 'error')
    } finally {
      setBusy(null)
    }
  }
  const spin = (k: K, icon: string) => (busy === k ? <span className="spinner" /> : <Icon name={icon} />)
  return { busy, run, spin }
}

// ---------------------------------------------------------------- auto-edit cards (Tools tab)

export function AutoEditCards({ disabled }: { disabled: boolean }) {
  const { busy, run, spin } = useRunner<'punch' | 'emoji' | 'snap' | 'montage'>()
  const [punch, setPunch] = useState<PunchInOptions>(DEFAULT_PUNCH)
  const [every, setEvery] = useState(2)
  const hasMusic = useStore((s) => s.project.clips.some((c) => c.kind === 'media' && s.project.tracks.find((t) => t.id === c.trackId)?.kind === 'audio'))
  const off = disabled || !!busy
  return (
    <>
      <div className="ai-card">
        <h5><Icon name="zoomIn" /> Punch-in zooms</h5>
        <p>Zooms in and out on new sentences and key words, the way editors keep talking-head videos moving.</p>
        <div className="seg" style={{ marginBottom: 8 }}>
          <button className={punch.style === 'cut' ? 'on' : ''} onClick={() => setPunch({ ...punch, style: 'cut' })}>Jump</button>
          <button className={punch.style === 'smooth' ? 'on' : ''} onClick={() => setPunch({ ...punch, style: 'smooth' })}>Slow push</button>
        </div>
        <Slider label="Zoom" value={punch.amount} min={1.05} max={1.4} step={0.01} onChange={(v) => setPunch({ ...punch, amount: v })} format={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="At most every" value={punch.minGap} min={1} max={8} step={0.5} onChange={(v) => setPunch({ ...punch, minGap: v })} format={(v) => `${v}s`} />
        <div className="row">
          <button className="btn accent" disabled={off} onClick={() => run('punch', () => punchIns(punch))}>{spin('punch', 'sparkle')} Add zooms</button>
          <button className="btn" disabled={off} onClick={removePunchIns}>Remove</button>
        </div>
      </div>

      <div className="ai-card">
        <h5><Icon name="smile" /> Emoji pops</h5>
        <p>Adds an emoji above the captions when a matching word is said (“money” 💰, “idea” 💡). Running it again replaces them.</p>
        <button className="btn accent" disabled={off} onClick={() => run('emoji', autoEmoji)}>{spin('emoji', 'sparkle')} Add emoji</button>
      </div>

      <div className="ai-card">
        <h5><Icon name="wave" /> Beat sync</h5>
        <p>Uses the music on your audio track. {hasMusic ? '' : 'Add a song first.'}</p>
        <button className="btn" disabled={off || !hasMusic} onClick={() => run('snap', snapToBeats)}>{spin('snap', 'magnet')} Snap cuts to the beat</button>
        <div className="row" style={{ marginTop: 8 }}>
          <select className="input" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
            {[1, 2, 4, 8].map((n) => <option key={n} value={n}>Cut every {n} beat{n > 1 ? 's' : ''}</option>)}
          </select>
          <button className="btn accent" disabled={off || !hasMusic} onClick={() => run('montage', () => montageToBeat(every))}>{spin('montage', 'scissors')} Montage</button>
        </div>
        <p className="small dim" style={{ marginTop: 6 }}>Montage lays the clips on your main track back to back, one per slot.</p>
      </div>
    </>
  )
}

// ---------------------------------------------------------------- create tab

export function CreateTab() {
  const hasClips = useStore((s) => s.project.clips.some((c) => c.kind === 'media'))
  return (
    <div className="panel-scroll">
      {!hasClips && <p className="dim small" style={{ padding: '0 14px' }}>Add a video to the timeline to use these.</p>}
      <ReelsCard disabled={!hasClips} />
      <CoverCard disabled={!hasClips} />
      <CopyCard disabled={!hasClips} />
    </div>
  )
}

let lastReels: { items: Highlight[]; picked: number[] } = { items: [], picked: [] }

function ReelsCard({ disabled }: { disabled: boolean }) {
  const { busy, run, spin } = useRunner<'find' | 'export'>()
  const [count, setCount] = useState(3)
  const [len, setLen] = useState(30)
  const [items, setItems] = useState<Highlight[]>(lastReels.items)
  const [picked, setPicked] = useState<number[]>(lastReels.picked)
  const [opts, setOpts] = useState({ vertical: true, captions: true, emphasis: true })
  const toggle = (i: number): void => setPicked(picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i])
  return (
    <div className="ai-card">
      <h5><Icon name="film" /> Reels from a long video</h5>
      <p>Finds the strongest moments in a podcast, vlog or talk and exports each as its own Reel — vertical, following the speaker, with captions.</p>
      <div className="row">
        <select className="input" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[2, 3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n} reels</option>)}
        </select>
        <select className="input" value={len} onChange={(e) => setLen(Number(e.target.value))}>
          {[15, 30, 45, 60, 90].map((s) => <option key={s} value={s}>~{s}s each</option>)}
        </select>
        <button
          className="btn accent"
          disabled={disabled || !!busy}
          onClick={() =>
            run('find', async () => {
              const r = await findReels(count, len)
              lastReels = { items: r, picked: r.map((_, i) => i) }
              setItems(r)
              setPicked(lastReels.picked)
              if (!r.length) S().notify('No clear highlights — try a shorter length')
            })
          }
        >
          {spin('find', 'search')} Find
        </button>
      </div>
      {items.length > 0 && (
        <>
          <div className="highlights">
            {items.map((h, i) => (
              <div key={i} className={`highlight ${picked.includes(i) ? '' : 'off'}`}>
                <div className="highlight-head row" style={{ justifyContent: 'space-between' }}>
                  <label className="check" style={{ margin: 0 }}>
                    <input type="checkbox" checked={picked.includes(i)} onChange={() => toggle(i)} />
                    <span className="mono small">Reel {i + 1} · {formatTime(h.start)} · {Math.round(h.end - h.start)}s</span>
                  </label>
                  <button className="icon-btn" title="Preview" onClick={() => seek(h.start, true)}><Icon name="play" size={12} /></button>
                </div>
                <div className="highlight-title">“{h.title}”</div>
              </div>
            ))}
          </div>
          <label className="check"><input type="checkbox" checked={opts.vertical} onChange={(e) => setOpts({ ...opts, vertical: e.target.checked })} /> Vertical 9:16, follow the speaker</label>
          <label className="check"><input type="checkbox" checked={opts.captions} onChange={(e) => setOpts({ ...opts, captions: e.target.checked })} /> Captions</label>
          {opts.captions && <label className="check"><input type="checkbox" checked={opts.emphasis} onChange={(e) => setOpts({ ...opts, emphasis: e.target.checked })} /> Colour key words</label>}
          <button
            className="btn accent wide"
            disabled={!picked.length || !!busy}
            onClick={() => run('export', () => exportReels(picked.sort((a, b) => a - b).map((i) => items[i]), opts))}
          >
            {spin('export', 'export')} Export {picked.length} reel{picked.length === 1 ? '' : 's'}
          </button>
        </>
      )}
    </div>
  )
}

function CoverCard({ disabled }: { disabled: boolean }) {
  const { busy, run, spin } = useRunner<'find' | 'save'>()
  const [items, setItems] = useState<CoverCandidate[]>([])
  const [sel, setSel] = useState<number | null>(null)
  const [withCaptions, setWithCaptions] = useState(false)
  return (
    <div className="ai-card">
      <h5><Icon name="image" /> Cover image</h5>
      <p>Ranks frames for sharpness, exposure, colour and a clear face. Your titles are included in the cover.</p>
      <button className="btn accent" disabled={disabled || !!busy} onClick={() => run('find', async () => { const r = await findCovers(6); setItems(r); setSel(r.length ? 0 : null); if (r[0]) seek(r[0].t) })}>
        {spin('find', 'sparkle')} Suggest covers
      </button>
      {items.length > 0 && (
        <>
          <div className="cover-grid">
            {items.map((c, i) => (
              <button key={c.t} className={`cover ${sel === i ? 'on' : ''}`} onClick={() => { setSel(i); seek(c.t) }} title={c.reasons.join(' · ')}>
                <img src={c.thumb} alt="" />
                <span className="mono">{formatTime(c.t)}</span>
              </button>
            ))}
          </div>
          {sel !== null && <p className="small dim">{items[sel].reasons.join(' · ') || 'Best balance of the frames sampled'}</p>}
          <label className="check"><input type="checkbox" checked={withCaptions} onChange={(e) => setWithCaptions(e.target.checked)} /> Include captions</label>
          <button className="btn wide" disabled={sel === null || !!busy} onClick={() => sel !== null && run('save', () => exportCover(items[sel].t, withCaptions))}>
            {spin('save', 'export')} Save cover as PNG
          </button>
        </>
      )}
    </div>
  )
}

let lastCopy: PostCopy | null = null

function CopyCard({ disabled }: { disabled: boolean }) {
  const { busy, run, spin } = useRunner<'quick' | 'model'>()
  const [copy, setCopy] = useState<PostCopy | null>(lastCopy)
  const keep = (c: PostCopy): void => {
    lastCopy = c
    setCopy(c)
  }
  const clip = (t: string): void => {
    void navigator.clipboard.writeText(t)
    S().notify('Copied')
  }
  return (
    <div className="ai-card">
      <h5><Icon name="hash" /> Hooks, title & hashtags</h5>
      <p>Built from what you actually say. The quick version is instant; the full write-up uses the local language model ({(LLM_MODEL.sizeMB / 1000).toFixed(1)} GB) and can take a few minutes on older Macs.</p>
      <div className="row">
        <button className="btn" disabled={disabled || !!busy} onClick={() => run('quick', async () => keep(await quickCopy()))}>{spin('quick', 'sparkle')} Quick</button>
        <button className="btn accent" disabled={disabled || !!busy} onClick={() => run('model', async () => keep(await modelCopy()))}>{spin('model', 'wand')} Write with AI</button>
      </div>
      {copy && (
        <div className="copy-out">
          {copy.title && <CopyRow label="Title" text={copy.title} onCopy={clip} />}
          {copy.hooks.map((h, i) => <CopyRow key={i} label={`Hook ${i + 1}`} text={h} onCopy={clip} />)}
          {copy.caption && <CopyRow label="Caption" text={copy.caption} onCopy={clip} />}
          {!!copy.hashtags.length && <CopyRow label="Hashtags" text={copy.hashtags.join(' ')} onCopy={clip} />}
        </div>
      )}
    </div>
  )
}

function CopyRow({ label, text, onCopy }: { label: string; text: string; onCopy: (t: string) => void }) {
  return (
    <div className="copy-row">
      <span className="panel-label">{label}</span>
      <div className="row">
        <span className="grow small">{text}</span>
        <button className="icon-btn" title="Copy" onClick={() => onCopy(text)}><Icon name="copy" size={12} /></button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- B-roll (Search tab)

let lastBroll: BrollSuggestion[] = []

export function BrollCard() {
  const { busy, run, spin } = useRunner<'find'>()
  const [items, setItems] = useState<BrollSuggestion[]>(lastBroll)
  const [added, setAdded] = useState<string[]>([])
  const hasClips = useStore((s) => s.project.clips.some((c) => c.kind === 'media'))
  return (
    <>
      <div className="ai-card">
        <h5><Icon name="film" /> Suggest B-roll</h5>
        <p>Matches what you’re saying to shots in your other imported videos, so cutaways land on the right words. Import your B-roll first; it doesn’t need to be on the timeline.</p>
        <button className="btn accent" disabled={!hasClips || !!busy} onClick={() => run('find', async () => { const r = await suggestBroll(); lastBroll = r; setItems(r); setAdded([]); if (!r.length) S().notify('No good matches found') })}>
          {spin('find', 'sparkle')} Suggest
        </button>
      </div>
      {items.map((s) => {
        const key = `${s.start}-${s.assetId}-${s.t}`
        return (
          <div key={key} className="hit">
            {s.thumb ? <img src={s.thumb} alt="" /> : <div className="thumb-ph" />}
            <div className="grow" style={{ minWidth: 0 }} onClick={() => seek(s.start)}>
              <div className="small">“{s.phrase.length > 60 ? `${s.phrase.slice(0, 60)}…` : s.phrase}”</div>
              <div className="mono small dim">{formatTime(s.start)} · {s.assetName}</div>
            </div>
            <button className="btn small" disabled={added.includes(key)} onClick={() => { insertBroll(s); setAdded([...added, key]) }}>
              {added.includes(key) ? 'Added' : 'Add'}
            </button>
          </div>
        )
      })}
    </>
  )
}
