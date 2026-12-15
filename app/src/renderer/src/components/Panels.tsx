// Left-side panels: Text, Elements, Transitions, Effects, Audio.
import { useEffect, useRef, useState } from 'react'
import { DEFAULT_TEXT_STYLE, DEFAULT_PROJECT_AUDIO, type TextStyle, TRANSITIONS, type TransitionType, clipEnd, newMediaClip } from '@shared/model'
import { BUILTIN_LOOKS } from '@shared/grade'
import { useStore } from '../store'
import {
  SHAPES, TEMPLATES, addAdjustment, addEmoji, addShape, addTemplate, addTextClip, applyLook, deleteStyle, savedLooks, savedStyles, transitionAllCuts
} from '../editing'
import { importPaths } from '../actions'
import { detectBeats } from '../ai/beats'
import { Icon } from './Icon'

const S = useStore.getState
const label = (s: string): string => s.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

function Panel({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>{title}</h3>
        {right}
      </div>
      <div className="panel-scroll">{children}</div>
    </div>
  )
}

// ---------- Text ----------

const TEXT_PRESETS: { label: string; content: string; style: Partial<TextStyle>; anim?: 'pop' | 'fade' | 'slide-up' | 'typewriter' }[] = [
  { label: 'Title', content: 'YOUR TITLE', style: { size: 110, bold: true }, anim: 'pop' },
  { label: 'Subtitle', content: 'Subtitle text', style: { size: 64, bold: false, strokeWidth: 0, shadow: true }, anim: 'fade' },
  { label: 'Label', content: 'LABEL', style: { size: 56, bold: true, background: '#ffd400', color: '#000000', strokeWidth: 0 }, anim: 'slide-up' },
  { label: 'Hook', content: 'Wait for it…', style: { size: 88, bold: true, color: '#ffd400' }, anim: 'pop' },
  { label: 'Typewriter', content: 'Typing this out', style: { size: 70, font: 'Courier New', bold: true, strokeWidth: 0, shadow: true }, anim: 'typewriter' },
  { label: 'Neon', content: 'NEON', style: { size: 120, bold: true, color: '#ff4fd8', stroke: '#ffffff', strokeWidth: 3, shadow: true, letterSpacing: 8 }, anim: 'fade' },
  { label: 'Serif', content: 'Elegant title', style: { size: 96, font: 'Didot', bold: false, italic: true, strokeWidth: 0, shadow: true }, anim: 'fade' },
  { label: 'Box', content: 'Boxed text', style: { size: 64, bold: true, background: '#000000', color: '#ffffff', strokeWidth: 0 }, anim: 'slide-up' }
]

export function TextPanel() {
  const [styles, setStyles] = useState(savedStyles())
  return (
    <Panel title="Text">
      <div className="panel-label">Presets</div>
      <div className="text-presets">
        {TEXT_PRESETS.map((t) => {
          const st = { ...DEFAULT_TEXT_STYLE, ...t.style }
          return (
            <button key={t.label} className="text-preset" onClick={() => addTextClip(t.content, t.style, t.anim ? { animIn: { type: t.anim, duration: t.anim === 'typewriter' ? 1 : 0.4 } } : {})}>
              <span style={{ fontFamily: st.font, fontWeight: st.bold ? 800 : 400, fontStyle: st.italic ? 'italic' : 'normal', color: st.color, background: st.background ?? 'transparent', padding: '0 6px', letterSpacing: (st.letterSpacing ?? 0) / 4 }}>{t.label}</span>
            </button>
          )
        })}
      </div>
      <div className="panel-label">Templates</div>
      <div className="template-list">
        {TEMPLATES.map((t) => (
          <button key={t.id} className="template" onClick={() => addTemplate(t.id)}>
            <span>{t.label}</span>
            <span className="dim small">{t.note}</span>
          </button>
        ))}
      </div>
      {styles.length > 0 && (
        <>
          <div className="panel-label">Your styles</div>
          <div className="chip-grid">
            {styles.map((s) => (
              <span key={s.name} className="chip chip-removable">
                <button style={{ fontFamily: s.style.font, color: s.style.color }} onClick={() => addTextClip('Your text', s.style)}>{s.name}</button>
                <button className="chip-x" onClick={() => { deleteStyle(s.name); setStyles(savedStyles()) }}>×</button>
              </span>
            ))}
          </div>
        </>
      )}
      <p className="dim small">Added at the playhead. Save a style from the inspector’s Text tab to reuse it here.</p>
    </Panel>
  )
}

// ---------- Elements ----------

const EMOJI = ['🔥', '😂', '😍', '🤯', '👀', '💯', '✨', '❤️', '👍', '👏', '🙌', '🎉', '💥', '⚡', '⭐', '✅', '❌', '⚠️', '👉', '👇', '➡️', '💰', '📈', '🚀', '🎯', '💡', '🤔', '😮', '😭', '🥳', '😎', '🙏']

function ShapeThumb({ id }: { id: string }) {
  const s = SHAPES.find((x) => x.id === id)!.spec
  const k = 52 / Math.max(s.width, s.height)
  const w = Math.max(3, s.width * k)
  const h = Math.max(3, s.height * k)
  return (
    <span
      className="shape-thumb"
      style={{
        width: w,
        height: s.type === 'line' ? 3 : h,
        borderRadius: s.type === 'ellipse' ? '50%' : s.radius * k,
        background: s.fill ?? 'transparent',
        border: s.stroke ? `${Math.max(2, s.strokeWidth * k)}px solid ${s.stroke}` : undefined
      }}
    />
  )
}

export function ElementsPanel() {
  return (
    <Panel title="Elements">
      <div className="panel-label">Shapes</div>
      <div className="tile-grid">
        {SHAPES.map((s) => (
          <button key={s.id} className="tile" title={`Add ${s.label.toLowerCase()}`} onClick={() => addShape(s.id)}>
            <span className="tile-art"><ShapeThumb id={s.id} /></span>
            <span className="small">{s.label}</span>
          </button>
        ))}
      </div>
      <div className="panel-label">Stickers</div>
      <div className="emoji-grid">
        {EMOJI.map((e) => <button key={e} className="emoji" onClick={() => addEmoji(e)}>{e}</button>)}
      </div>
      <div className="panel-label">Layers</div>
      <button className="template" onClick={addAdjustment}>
        <span>Adjustment layer</span>
        <span className="dim small">Colour and blur everything below it</span>
      </button>
      <button className="template" onClick={async () => {
        const paths = await window.vanta.pickMedia()
        const assets = await importPaths(paths)
        for (const a of assets) {
          if (a.kind === 'audio') continue
          S().commit((p) => {
            const track = p.tracks.find((t) => t.kind === 'video')!
            const c = newMediaClip(a, track.id, S().playhead)
            c.fit = 'fit'
            c.transform = { x: 0.28, y: -0.3, scale: 0.38, rotation: 0 }
            if (a.kind === 'image') c.out = 3
            return { ...p, clips: [...p.clips, c] }
          }, { label: 'Add overlay' })
        }
      }}>
        <span>Image or video overlay</span>
        <span className="dim small">Logo, sticker or picture-in-picture</span>
      </button>
    </Panel>
  )
}

// ---------- Transitions ----------

function TransitionArt({ type }: { type: TransitionType }) {
  return (
    <span className={`tr-art tr-${type.split('-')[0]}`} data-dir={type.split('-')[1] ?? ''}>
      <span className="tr-a" />
      <span className="tr-b" />
    </span>
  )
}

export function TransitionsPanel() {
  const [len, setLen] = useState(0.5)
  return (
    <Panel title="Transitions">
      <p className="dim small">Drag onto a cut in the timeline, or click to add between all clips of the selected track.</p>
      <label className="field slider">
        <span>Length</span>
        <input type="range" min={0.1} max={2} step={0.05} value={len} onChange={(e) => setLen(Number(e.target.value))} />
        <span className="mono val">{len.toFixed(2)}s</span>
      </label>
      <div className="tile-grid">
        {TRANSITIONS.map((t) => (
          <button
            key={t}
            className="tile"
            draggable
            onDragStart={(e) => e.dataTransfer.setData('vanta/transition', t)}
            onClick={() => {
              const n = transitionAllCuts(t, len)
              S().notify(n ? `Added ${label(t).toLowerCase()} to ${n} cut${n === 1 ? '' : 's'}.` : 'No cuts to add a transition to yet.', n ? 'info' : 'error')
            }}
            title="Click: every cut · Drag: one cut"
          >
            <TransitionArt type={t} />
            <span className="small">{label(t)}</span>
          </button>
        ))}
      </div>
    </Panel>
  )
}

// ---------- Effects ----------

export function EffectsPanel() {
  const sel = useStore((s) => s.selection.length)
  return (
    <Panel title="Effects">
      <div className="panel-label">Looks</div>
      <p className="dim small">{sel ? 'Applies to the selected clips.' : 'Applies to every clip. Select clips to change only those.'}</p>
      <div className="look-grid wide">
        {[...BUILTIN_LOOKS, ...savedLooks()].map((l) => (
          <button key={l.name} className="template" onClick={() => applyLook(l)}>
            <span>{l.name}</span>
          </button>
        ))}
      </div>
      <div className="panel-label">Layers</div>
      <button className="template" onClick={addAdjustment}>
        <span>Adjustment layer</span>
        <span className="dim small">Grade or blur everything underneath, for as long as it lasts</span>
      </button>
      <div className="panel-label">Per clip</div>
      <p className="dim small">Select a clip, then use the inspector’s <b>Colour</b> tab (wheels, curves, HSL, LUTs, match) and <b>Effects</b> tab (green screen, masks, blur, stabilise, reverse).</p>
    </Panel>
  )
}

// ---------- Audio ----------

function Recorder() {
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle')
  const [secs, setSecs] = useState(0)
  const [level, setLevel] = useState(0)
  const [playAlong, setPlayAlong] = useState(true)
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; start: number; at: number; chunks: Blob[]; raf: number; ctx: AudioContext } | null>(null)
  useEffect(() => () => {
    const r = rec.current
    if (r) {
      r.mr.state !== 'inactive' && r.mr.stop()
      r.stream.getTracks().forEach((t) => t.stop())
      cancelAnimationFrame(r.raf)
      void r.ctx.close()
    }
  }, [])

  const start = async (): Promise<void> => {
    setState('starting')
    try {
      if (!(await window.vanta.micAccess())) {
        S().notify('Vanta needs microphone access. Allow it in System Preferences → Security & Privacy → Microphone.', 'error')
        setState('idle')
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm'
      const mr = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 128000 })
      const chunks: Blob[] = []
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      const ctx = new AudioContext()
      const an = ctx.createAnalyser()
      an.fftSize = 512
      ctx.createMediaStreamSource(stream).connect(an)
      const buf = new Float32Array(an.fftSize)
      const at = S().playhead
      const r = { mr, stream, start: performance.now(), at, chunks, raf: 0, ctx }
      const tick = (): void => {
        an.getFloatTimeDomainData(buf)
        let m = 0
        for (const v of buf) m = Math.max(m, Math.abs(v))
        setLevel(m)
        setSecs((performance.now() - r.start) / 1000)
        r.raf = requestAnimationFrame(tick)
      }
      rec.current = r
      mr.start(500)
      tick()
      if (playAlong) S().setPlaying(true)
      setState('recording')
    } catch (e) {
      S().notify(`Could not start recording: ${(e as Error).message}`, 'error')
      setState('idle')
    }
  }

  const stop = async (): Promise<void> => {
    const r = rec.current
    if (!r) return
    setState('saving')
    S().setPlaying(false)
    cancelAnimationFrame(r.raf)
    await new Promise<void>((res) => {
      r.mr.onstop = () => res()
      r.mr.stop()
    })
    r.stream.getTracks().forEach((t) => t.stop())
    void r.ctx.close()
    rec.current = null
    try {
      const blob = new Blob(r.chunks, { type: 'audio/webm' })
      const path = await window.vanta.saveRecording(new Uint8Array(await blob.arrayBuffer()), 'webm')
      const [asset] = await importPaths([path])
      if (asset) {
        S().commit((p) => {
          // First audio track that is free over the recording; add one if none is.
          const end = r.at + asset.duration
          let track = p.tracks.find((t) => t.kind === 'audio' && !p.clips.some((c) => c.trackId === t.id && c.start < end && clipEnd(c) > r.at))
          let q = p
          if (!track) {
            track = { id: `trk_${Date.now().toString(36)}`, kind: 'audio', name: 'Voiceover', muted: false, hidden: false, locked: false }
            q = { ...p, tracks: [...p.tracks, track] }
          }
          const c = newMediaClip(asset, track.id, r.at)
          return { ...q, clips: [...q.clips, c] }
        }, { label: 'Record voiceover' })
        S().notify('Voiceover added to the timeline.')
      }
    } catch (e) {
      S().notify(`Could not save the recording: ${(e as Error).message}`, 'error')
    }
    setState('idle')
    setSecs(0)
  }

  return (
    <div className="recorder">
      <div className="rec-row">
        <button className={`rec-btn ${state === 'recording' ? 'on' : ''}`} disabled={state === 'starting' || state === 'saving'} onClick={state === 'recording' ? stop : start} title={state === 'recording' ? 'Stop' : 'Record at the playhead'}>
          <Icon name={state === 'recording' ? 'pause' : 'rec'} size={18} />
        </button>
        <div className="rec-info">
          <div className="mono">{state === 'recording' ? `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}` : state === 'saving' ? 'Saving…' : 'Voiceover'}</div>
          <div className="rec-meter"><div style={{ width: `${Math.min(100, level * 140)}%` }} /></div>
        </div>
      </div>
      <label className="check small"><input type="checkbox" checked={playAlong} disabled={state !== 'idle'} onChange={(e) => setPlayAlong(e.target.checked)} /> Play the video while recording (use headphones)</label>
    </div>
  )
}

export function AudioPanel() {
  const project = useStore((s) => s.project)
  const [busy, setBusy] = useState<string | null>(null)
  const music = project.assets.filter((a) => a.kind === 'audio' || (a.kind === 'video' && a.hasAudio && project.clips.some((c) => c.assetId === a.id && project.tracks.find((t) => t.id === c.trackId)?.kind === 'audio')))
  const audio = project.audio ?? DEFAULT_PROJECT_AUDIO
  const setAudio = (patch: Partial<typeof audio>, key: string): void => S().commit((p) => ({ ...p, audio: { ...(p.audio ?? DEFAULT_PROJECT_AUDIO), ...patch } }), { coalesce: `audio:${key}` })
  const beats = async (id: string): Promise<void> => {
    const a = project.assets.find((x) => x.id === id)
    if (!a) return
    setBusy(id)
    try {
      const r = await detectBeats(a)
      S().patchAsset(id, { beats: r.beats, bpm: r.bpm })
      S().notify(`${r.bpm} BPM · ${r.beats.length} beats. Clips now snap to them.`)
    } catch (e) {
      S().notify(`Beat detection failed: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(null)
    }
  }
  return (
    <Panel title="Audio">
      <div className="panel-label">Record</div>
      <Recorder />
      <div className="panel-label">Mix</div>
      <label className="field">
        <span>Loudness</span>
        <select className="input" value={audio.loudness ?? 'off'} onChange={(e) => setAudio({ loudness: e.target.value === 'off' ? null : Number(e.target.value) }, 'lufs')}>
          <option value="-14">−14 LUFS · social</option>
          <option value="-16">−16 LUFS · podcast</option>
          <option value="-23">−23 LUFS · broadcast</option>
          <option value="off">Off</option>
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={audio.duck} onChange={(e) => setAudio({ duck: e.target.checked }, 'duck')} /> Duck music under speech</label>
      <p className="dim small">Ducking lowers clips on audio tracks while video or voiceover clips have speech.</p>
      <div className="panel-label">Beats</div>
      {!music.length && <p className="dim small">Add music to an audio track to find its beats.</p>}
      {music.map((a) => (
        <div key={a.id} className="beat-row">
          <span className="ellipsis">{a.name}</span>
          {a.bpm ? <span className="mono small dim">{a.bpm} BPM</span> : null}
          <button className="btn small ghost" disabled={busy === a.id} onClick={() => beats(a.id)}>{busy === a.id ? 'Listening…' : a.beats ? 'Redo' : 'Find beats'}</button>
        </div>
      ))}
      <div className="panel-label">Sound effects</div>
      <p className="dim small">Import your own sound effects from the Media tab and drop them on an audio track. Use the inspector’s Audio tab for noise removal, voice enhance, EQ and volume keyframes.</p>
    </Panel>
  )
}
