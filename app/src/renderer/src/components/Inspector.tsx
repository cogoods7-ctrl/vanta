import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  ASPECT_PRESETS, type AspectKey, type AudioFx, BLEND_MODES, type BlendMode, type Clip, type ColorGrade, type CurvePoint, DEFAULT_AUDIO_FX,
  DEFAULT_PROJECT_AUDIO, type Easing, HSL_RANGES, type HslRange, type Mask, TEXT_ANIMS, type TextAnimType, type TextStyle, TRANSITIONS,
  type TransitionType, defaultGrade, findAsset, ANIM_PROPS, type Asset, type BackgroundFx, DEFAULT_BACKGROUND
} from '@shared/model'
import { BUILTIN_LOOKS, HSL_HUES, type Look, isNeutralGrade } from '@shared/grade'
import { hasKeys, prevClip, transitionIn } from '@shared/anim'
import { type InspectorTab, useStore, selectedClips } from '../store'
import { autoReframe } from '../ai/reframe'
import { ensureMatte } from '../ai/matte'
import { followFace, stopFollowing, unnestClip } from '../nesting'
import {
  SPEED_RAMPS, applyLook, deleteLook, deleteStyle, deriveClip, detachAudio, freezeFrame, matchColor, savedLooks, savedStyles, saveLook,
  saveStyle, setTransition, speedRamp, transitionAllCuts, unlink, clearKeys
} from '../editing'
import { availableFonts } from '../engine/generated'
import { ColorWheel, CurveEditor, KeySlider, Section, Seg, Slider, deg, pct, secs, signed } from './controls'
import { Icon } from './Icon'

export { Slider } from './controls'

const S = useStore.getState

type Upd = (patch: Partial<Clip> | ((c: Clip) => Partial<Clip>), key: string) => void

const label = (s: string): string => s.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

// ---------- Video / frame ----------

const PIP: { id: string; label: string; x: number; y: number }[] = [
  { id: 'tl', label: '↖', x: -0.3, y: -0.33 },
  { id: 'tr', label: '↗', x: 0.3, y: -0.33 },
  { id: 'c', label: '•', x: 0, y: 0 },
  { id: 'bl', label: '↙', x: -0.3, y: 0.33 },
  { id: 'br', label: '↘', x: 0.3, y: 0.33 }
]

/** Overlays (text, stickers, picture-in-picture) can ride along with a face in the video below. */
function FollowSection({ clip }: { clip: Clip }) {
  const [busy, setBusy] = useState(false)
  const project = useStore((s) => s.project)
  const main = [...project.tracks].reverse().find((t) => t.kind === 'video')
  if (clip.trackId === main?.id || clip.kind === 'adjustment') return null
  const target = clip.follow ? project.clips.find((c) => c.id === clip.follow!.clipId) : undefined
  return (
    <Section title="Follow">
      {clip.follow ? (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="small">Following the face in {target?.label ?? 'the clip below'}</span>
          <button className="btn small ghost" onClick={() => stopFollowing(clip.id)}>Stop</button>
        </div>
      ) : (
        <>
          <button
            className="btn small"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await followFace(clip.id)
              } catch (e) {
                S().notify(`Tracking failed: ${(e as Error).message}`, 'error')
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? <span className="spinner" /> : <Icon name="person" />} Follow the face below
          </button>
          <p className="small dim">Keeps this where it is relative to the face, as the person moves.</p>
        </>
      )}
    </Section>
  )
}

function TransformSection({ clip, upd }: { clip: Clip; upd: Upd }) {
  const media = clip.kind === 'media'
  return (
    <Section title="Position & size">
      {media && (
        <Seg value={clip.fit} options={[{ id: 'fill', label: 'Fill frame' }, { id: 'fit', label: 'Fit inside' }]} onChange={(f) => upd({ fit: f }, 'fit')} />
      )}
      <KeySlider clip={clip} prop="scale" label="Scale" min={0.05} max={4} format={pct} reset={1} />
      <KeySlider clip={clip} prop="x" label="X" min={-1} max={1} format={pct} reset={0} />
      <KeySlider clip={clip} prop="y" label="Y" min={-1} max={1} format={pct} reset={0} />
      <KeySlider clip={clip} prop="rotation" label="Rotate" min={-180} max={180} step={1} format={deg} reset={0} />
      <KeySlider clip={clip} prop="opacity" label="Opacity" min={0} max={1} format={pct} reset={1} />
      {media && (
        <div className="row">
          <span className="small dim">Picture-in-picture</span>
          <div className="pip-grid">
            {PIP.map((p) => (
              <button key={p.id} className="btn small ghost" title="Small corner window" onClick={() => upd((c) => ({ fit: 'fit', transform: { ...c.transform, scale: p.id === 'c' ? 1 : 0.38, x: p.x, y: p.y } }), 'pip')}>{p.label}</button>
            ))}
          </div>
        </div>
      )}
      <div className="row">
        <button className={`btn small ${clip.flipH ? 'on' : 'ghost'}`} onClick={() => upd({ flipH: !clip.flipH }, 'flipH')}><Icon name="flip" /> Flip H</button>
        <button className={`btn small ${clip.flipV ? 'on' : 'ghost'}`} onClick={() => upd({ flipV: !clip.flipV }, 'flipV')}><span style={{ display: 'inline-flex', transform: 'rotate(90deg)' }}><Icon name="flip" /></span> Flip V</button>
      </div>
      <label className="field">
        <span>Blend</span>
        <select className="input" value={clip.blend ?? 'normal'} onChange={(e) => upd({ blend: e.target.value as BlendMode }, 'blend')}>
          {BLEND_MODES.map((b) => <option key={b} value={b}>{label(b)}</option>)}
        </select>
      </label>
    </Section>
  )
}

function CropSection({ clip, upd }: { clip: Clip; upd: Upd }) {
  const c = clip.crop ?? { l: 0, t: 0, r: 0, b: 0 }
  const set = (k: keyof typeof c, v: number): void => upd((x) => ({ crop: { ...(x.crop ?? { l: 0, t: 0, r: 0, b: 0 }), [k]: Math.min(v, 0.95 - (k === 'l' ? c.r : k === 'r' ? c.l : k === 't' ? c.b : c.t)) } }), 'crop')
  return (
    <Section title="Crop" collapsed={!clip.crop} right={clip.crop ? <button className="link small" onClick={() => upd({ crop: undefined }, 'crop-reset')}>Reset</button> : undefined}>
      <Slider label="Left" value={c.l} min={0} max={0.9} format={pct} reset={0} onChange={(v) => set('l', v)} />
      <Slider label="Right" value={c.r} min={0} max={0.9} format={pct} reset={0} onChange={(v) => set('r', v)} />
      <Slider label="Top" value={c.t} min={0} max={0.9} format={pct} reset={0} onChange={(v) => set('t', v)} />
      <Slider label="Bottom" value={c.b} min={0} max={0.9} format={pct} reset={0} onChange={(v) => set('b', v)} />
    </Section>
  )
}

function TransitionSection({ clip }: { clip: Clip }) {
  const project = useStore((s) => s.project)
  const prev = prevClip(project, clip)
  if (!prev) return null
  const tr = clip.transition
  const max = Math.max(0.1, Math.min(3, transitionIn({ ...project, clips: project.clips.map((c) => (c.id === clip.id ? { ...c, transition: { type: 'crossfade', duration: 99 } } : c)) }, { ...clip, transition: { type: 'crossfade', duration: 99 } })))
  return (
    <Section title="Transition in" right={tr ? <button className="link small" onClick={() => setTransition(clip.id, null)}>Remove</button> : undefined}>
      <select className="input" value={tr?.type ?? ''} onChange={(e) => setTransition(clip.id, (e.target.value || null) as TransitionType | null, tr?.duration ?? Math.min(0.5, max))}>
        <option value="">None (hard cut)</option>
        {TRANSITIONS.map((t) => <option key={t} value={t}>{label(t)}</option>)}
      </select>
      {tr && (
        <>
          <Slider label="Length" value={tr.duration} min={0.1} max={max} step={0.05} format={secs} onChange={(v) => S().updateClip(clip.id, (c) => ({ transition: { ...c.transition!, duration: v } }), 'trdur')} />
          <button className="btn small ghost" onClick={() => {
            const n = transitionAllCuts(tr.type, tr.duration)
            S().notify(`Added ${label(tr.type).toLowerCase()} to ${n} cut${n === 1 ? '' : 's'}.`)
          }}>Apply to all cuts</button>
        </>
      )}
    </Section>
  )
}

function TimingSection({ clip, upd }: { clip: Clip; upd: Upd }) {
  const asset = findAsset(useStore.getState().project, clip.assetId)
  const isVideo = clip.kind === 'media' && asset?.kind === 'video'
  return (
    <Section title="Timing">
      {isVideo && !clip.freeze && <Slider label="Speed" value={clip.speed} min={0.1} max={8} step={0.05} format={(v) => `${v.toFixed(2)}×`} reset={1} onChange={(v) => upd({ speed: v }, 'speed')} />}
      <Slider label="Fade in" value={clip.fadeIn} min={0} max={3} step={0.05} format={secs} reset={0} onChange={(v) => upd({ fadeIn: v }, 'fi')} />
      <Slider label="Fade out" value={clip.fadeOut} min={0} max={3} step={0.05} format={secs} reset={0} onChange={(v) => upd({ fadeOut: v }, 'fo')} />
      {isVideo && !clip.freeze && (
        <>
          <div className="small dim">Speed ramps</div>
          <div className="chip-grid">
            {SPEED_RAMPS.map((r) => <button key={r.id} className="chip" onClick={() => speedRamp(r.id)}>{r.label}</button>)}
          </div>
        </>
      )}
    </Section>
  )
}

function ReframeSection({ clip, upd }: { clip: Clip; upd: Upd }) {
  const project = useStore((s) => s.project)
  const asset = findAsset(project, clip.assetId)
  const [busy, setBusy] = useState(false)
  if (!asset || asset.kind !== 'video' || asset.width / asset.height <= project.settings.width / project.settings.height + 0.05) return null
  return (
    <Section title="Auto-reframe">
      <label className="check">
        <input
          type="checkbox"
          checked={!!clip.reframe}
          disabled={busy}
          onChange={async (e) => {
            const on = e.target.checked
            if (on && !asset.faceTrack) {
              setBusy(true)
              try {
                await autoReframe(asset)
              } finally {
                setBusy(false)
              }
            }
            upd({ reframe: on, fit: 'fill' }, 'reframe')
          }}
        />
        Follow faces in the wide shot
      </label>
      {busy && <div className="dim small">Tracking faces…</div>}
    </Section>
  )
}

function ShapeSection({ clip, upd }: { clip: Clip; upd: Upd }) {
  const s = clip.shape!
  const set = (patch: Partial<typeof s>, key: string): void => upd((c) => ({ shape: { ...c.shape!, ...patch } }), key)
  return (
    <Section title="Shape">
      <div className="row colors">
        <label>Fill <input type="checkbox" checked={!!s.fill} onChange={(e) => set({ fill: e.target.checked ? '#ffffff' : null }, 'fillon')} />{s.fill && <input type="color" value={s.fill} onChange={(e) => set({ fill: e.target.value }, 'fill')} />}</label>
        <label>Outline <input type="checkbox" checked={!!s.stroke} onChange={(e) => set({ stroke: e.target.checked ? '#ffffff' : null, strokeWidth: s.strokeWidth || 6 }, 'strokeon')} />{s.stroke && <input type="color" value={s.stroke} onChange={(e) => set({ stroke: e.target.value }, 'stroke')} />}</label>
      </div>
      <Slider label="Width" value={s.width} min={10} max={1920} step={1} format={(v) => `${v}`} onChange={(v) => set({ width: v }, 'sw')} />
      {s.type !== 'line' && <Slider label="Height" value={s.height} min={10} max={1920} step={1} format={(v) => `${v}`} onChange={(v) => set({ height: v }, 'sh')} />}
      {s.stroke && <Slider label="Outline" value={s.strokeWidth} min={1} max={60} step={1} format={(v) => `${v}`} onChange={(v) => set({ strokeWidth: v }, 'ssw')} />}
      {s.type === 'rect' && <Slider label="Corners" value={s.radius} min={0} max={Math.min(s.width, s.height) / 2} step={1} format={(v) => `${v}`} onChange={(v) => set({ radius: v }, 'sr')} />}
    </Section>
  )
}

function VideoTab({ clip, upd }: { clip: Clip; upd: Upd }) {
  return (
    <>
      {clip.kind === 'shape' && clip.shape && <ShapeSection clip={clip} upd={upd} />}
      <TransformSection clip={clip} upd={upd} />
      {clip.kind === 'media' && <ReframeSection clip={clip} upd={upd} />}
      <FollowSection clip={clip} />
      {clip.nested && (
        <Section title="Nested clip">
          <p className="small dim">{clip.nested.clips.length} clips rendered into one. Un-nest to edit them again.</p>
          <button className="btn small" onClick={() => unnestClip(clip.id)}>Un-nest</button>
        </Section>
      )}
      {clip.kind === 'media' && <CropSection clip={clip} upd={upd} />}
      <TransitionSection clip={clip} />
      <TimingSection clip={clip} upd={upd} />
    </>
  )
}

// ---------- Text ----------

function TextTab({ clip, upd }: { clip: Clip; upd: Upd }) {
  const st = clip.text!.style
  const fonts = useMemo(() => availableFonts(), [])
  const [styles, setStyles] = useState(savedStyles())
  const setStyle = (patch: Partial<TextStyle>, key: string): void => upd((c) => ({ text: { content: c.text!.content, style: { ...c.text!.style, ...patch } } }), key)
  return (
    <>
      <Section title="Text">
        <textarea className="input" rows={3} value={clip.text!.content} onChange={(e) => upd((c) => ({ text: { ...c.text!, content: e.target.value }, label: e.target.value }), 'content')} />
        <select className="input" value={st.font} onChange={(e) => setStyle({ font: e.target.value }, 'font')} style={{ fontFamily: st.font }}>
          {(fonts.includes(st.font) ? fonts : [st.font, ...fonts]).map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
        </select>
        <div className="row">
          <button className={`btn small ${st.bold ? 'on' : 'ghost'}`} onClick={() => setStyle({ bold: !st.bold }, 'bold')}><b>B</b></button>
          <button className={`btn small ${st.italic ? 'on' : 'ghost'}`} onClick={() => setStyle({ italic: !st.italic }, 'italic')}><i>I</i></button>
          <Seg value={st.align} options={[{ id: 'left', label: 'Left' }, { id: 'center', label: 'Centre' }, { id: 'right', label: 'Right' }]} onChange={(a) => setStyle({ align: a }, 'align')} />
        </div>
        <Slider label="Size" value={st.size} min={16} max={400} step={1} format={(v) => `${v}`} onChange={(v) => setStyle({ size: v }, 'size')} />
        <Slider label="Spacing" value={st.letterSpacing ?? 0} min={-10} max={60} step={1} format={(v) => `${v}`} reset={0} onChange={(v) => setStyle({ letterSpacing: v }, 'ls')} />
        <Slider label="Line height" value={st.lineHeight ?? 1.15} min={0.8} max={2.5} step={0.05} format={(v) => v.toFixed(2)} reset={1.15} onChange={(v) => setStyle({ lineHeight: v }, 'lh')} />
      </Section>
      <Section title="Style">
        <div className="row colors">
          <label>Fill <input type="color" value={st.color} onChange={(e) => setStyle({ color: e.target.value }, 'color')} /></label>
          <label>Outline <input type="color" value={st.stroke} onChange={(e) => setStyle({ stroke: e.target.value }, 'stroke')} /></label>
          <label>
            Box <input type="checkbox" checked={!!st.background} onChange={(e) => setStyle({ background: e.target.checked ? '#000000' : null }, 'bgon')} />
            {st.background && <input type="color" value={st.background} onChange={(e) => setStyle({ background: e.target.value }, 'bg')} />}
          </label>
        </div>
        <Slider label="Outline" value={st.strokeWidth} min={0} max={20} step={1} format={(v) => `${v}`} onChange={(v) => setStyle({ strokeWidth: v }, 'sw')} />
        <label className="check"><input type="checkbox" checked={!!st.shadow} onChange={(e) => setStyle({ shadow: e.target.checked }, 'shadow')} /> Drop shadow</label>
      </Section>
      <Section title="Saved styles">
        <div className="chip-grid">
          {styles.map((s) => (
            <span key={s.name} className="chip chip-removable">
              <button onClick={() => setStyle(s.style, 'style')} style={{ fontFamily: s.style.font, color: s.style.color }}>{s.name}</button>
              <button className="chip-x" title="Delete style" onClick={() => { deleteStyle(s.name); setStyles(savedStyles()) }}>×</button>
            </span>
          ))}
          <button className="chip" onClick={() => {
            const name = prompt('Name this text style')
            if (name) { saveStyle(name, st); setStyles(savedStyles()) }
          }}>+ Save current</button>
        </div>
      </Section>
    </>
  )
}

// ---------- Animate ----------

const PROP_LABEL: Record<string, string> = { x: 'Position X', y: 'Position Y', scale: 'Scale', rotation: 'Rotation', opacity: 'Opacity', volume: 'Volume' }

function AnimateTab({ clip, upd }: { clip: Clip; upd: Upd }) {
  const animated = ANIM_PROPS.filter((p) => hasKeys(clip, p))
  const ease = clip.keyframes ? Object.values(clip.keyframes).flatMap((k) => k ?? [])[0]?.ease ?? 'ease-in-out' : 'ease-in-out'
  const setEase = (e: Easing): void =>
    upd((c) => ({ keyframes: Object.fromEntries(Object.entries(c.keyframes ?? {}).map(([k, ks]) => [k, (ks ?? []).map((x) => ({ ...x, ease: e }))])) }), 'ease')
  const animSel = (which: 'animIn' | 'animOut') => {
    const a = clip[which]
    return (
      <>
        <select className="input" value={a?.type ?? 'none'} onChange={(e) => upd({ [which]: e.target.value === 'none' ? undefined : { type: e.target.value as TextAnimType, duration: a?.duration ?? 0.5 } }, which)}>
          {TEXT_ANIMS.map((t) => <option key={t} value={t}>{label(t)}</option>)}
        </select>
        {a && <Slider label="Length" value={a.duration} min={0.1} max={2} step={0.05} format={secs} onChange={(v) => upd((c) => ({ [which]: { ...c[which]!, duration: v } }), `${which}d`)} />}
      </>
    )
  }
  return (
    <>
      <Section title="In animation">{animSel('animIn')}</Section>
      <Section title="Out animation">{animSel('animOut')}</Section>
      <Section title="Keyframes" right={animated.length ? <button className="link small" onClick={() => clearKeys(clip.id)}>Clear all</button> : undefined}>
        {!animated.length && (
          <p className="dim small">
            Move the playhead, then click the <Icon name="diamond" size={11} /> next to any slider in the Video or Audio tab. Change the value at another time and Vanta animates between them.
          </p>
        )}
        {animated.map((p) => (
          <div key={p} className="kf-row">
            <span>{PROP_LABEL[p]}</span>
            <span className="mono small dim">{clip.keyframes![p]!.length} keys</span>
            <button className="link small" onClick={() => clearKeys(clip.id, p)}>Clear</button>
          </div>
        ))}
        {animated.length > 0 && (
          <label className="field">
            <span>Easing</span>
            <select className="input" value={ease} onChange={(e) => setEase(e.target.value as Easing)}>
              {(['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'] as Easing[]).map((e) => <option key={e} value={e}>{label(e)}</option>)}
            </select>
          </label>
        )}
      </Section>
    </>
  )
}

// ---------- Colour ----------

function LookSwatch({ look, onApply, onDelete }: { look: Look; onApply: () => void; onDelete?: () => void }) {
  const g = look.grade
  // A rough colour hint for the swatch.
  const warm = g.temperature * 40
  const style = {
    background: `linear-gradient(135deg, hsl(${200 - warm} ${Math.round(look.filters.saturation * 45)}% ${30 + g.exposure * 20}%), hsl(${30 + warm} ${Math.round(look.filters.saturation * 60)}% ${55 + g.exposure * 20}%))`,
    filter: `contrast(${look.filters.contrast})`
  }
  return (
    <span className="look">
      <button className="look-swatch" style={style} onClick={onApply} title={`Apply ${look.name}`} />
      <span className="small">{look.name}</span>
      {onDelete && <button className="chip-x" title="Delete look" onClick={onDelete}>×</button>}
    </span>
  )
}

function ColorTab({ clip, upd }: { clip: Clip; upd: Upd }) {
  const project = useStore((s) => s.project)
  const g = clip.grade ?? defaultGrade()
  const f = clip.filters
  const [curve, setCurve] = useState<'master' | 'r' | 'g' | 'b'>('master')
  const [hsl, setHsl] = useState<HslRange>('red')
  const [looks, setLooks] = useState(savedLooks())
  const [ref, setRef] = useState('')
  const setG = (patch: Partial<ColorGrade> | ((g: ColorGrade) => Partial<ColorGrade>), key: string): void =>
    upd((c) => {
      const cur = c.grade ?? defaultGrade()
      return { grade: { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) } }
    }, key)
  const setF = (k: keyof typeof f, v: number): void => upd((c) => ({ filters: { ...c.filters, [k]: v } }), k)
  const others = project.clips.filter((c) => c.kind === 'media' && c.id !== clip.id && findAsset(project, c.assetId)?.kind !== 'audio')
  const h = g.hsl[hsl] ?? { h: 0, s: 0, l: 0 }
  const curveColor = { master: '#f2f2f2', r: '#ff5a5a', g: '#4fd67a', b: '#5aa8ff' }[curve]
  return (
    <>
      <Section title="Looks">
        <div className="look-grid">
          {BUILTIN_LOOKS.map((l) => <LookSwatch key={l.name} look={l} onApply={() => applyLook(l, [clip.id])} />)}
          {looks.map((l) => <LookSwatch key={`u-${l.name}`} look={l} onApply={() => applyLook(l, [clip.id])} onDelete={() => { deleteLook(l.name); setLooks(savedLooks()) }} />)}
        </div>
        <div className="row">
          <button className="btn small ghost" onClick={() => { const n = prompt('Name this look'); if (n) { saveLook(n, clip); setLooks(savedLooks()) } }}>Save look</button>
          <button className="btn small ghost" onClick={() => applyLook({ name: 'current', filters: clip.filters, grade: g }, project.clips.filter((c) => c.kind === 'media' && findAsset(project, c.assetId)?.kind !== 'audio').map((c) => c.id))}>Apply to all clips</button>
          {(!isNeutralGrade(clip.grade) || f.brightness !== 0 || f.contrast !== 1 || f.saturation !== 1) && (
            <button className="btn small ghost" onClick={() => upd({ grade: undefined, filters: { brightness: 0, contrast: 1, saturation: 1 } }, 'reset')}>Reset</button>
          )}
        </div>
      </Section>
      <Section title="Light">
        <Slider label="Exposure" value={g.exposure} min={-2} max={2} format={signed} reset={0} onChange={(v) => setG({ exposure: v }, 'exp')} />
        <Slider label="Contrast" value={f.contrast} min={0.5} max={1.8} format={(v) => v.toFixed(2)} reset={1} onChange={(v) => setF('contrast', v)} />
        <Slider label="Brightness" value={f.brightness} min={-0.5} max={0.5} format={signed} reset={0} onChange={(v) => setF('brightness', v)} />
        <Slider label="Highlights" value={g.highlights} min={-1} max={1} format={signed} reset={0} onChange={(v) => setG({ highlights: v }, 'hi')} />
        <Slider label="Shadows" value={g.shadows} min={-1} max={1} format={signed} reset={0} onChange={(v) => setG({ shadows: v }, 'sh')} />
      </Section>
      <Section title="Colour">
        <Slider label="Temperature" value={g.temperature} min={-1} max={1} format={signed} reset={0} onChange={(v) => setG({ temperature: v }, 'temp')} />
        <Slider label="Tint" value={g.tint} min={-1} max={1} format={signed} reset={0} onChange={(v) => setG({ tint: v }, 'tint')} />
        <Slider label="Saturation" value={f.saturation} min={0} max={2.5} format={(v) => v.toFixed(2)} reset={1} onChange={(v) => setF('saturation', v)} />
      </Section>
      <Section title="Colour wheels" collapsed>
        <div className="wheels">
          <ColorWheel label="Shadows" value={g.lift} onChange={(v) => setG({ lift: v }, 'lift')} />
          <ColorWheel label="Midtones" value={g.gamma} onChange={(v) => setG({ gamma: v }, 'gamma')} />
          <ColorWheel label="Highlights" value={g.gain} onChange={(v) => setG({ gain: v }, 'gain')} />
        </div>
      </Section>
      <Section title="Curves" collapsed>
        <Seg value={curve} options={[{ id: 'master', label: 'RGB' }, { id: 'r', label: 'R' }, { id: 'g', label: 'G' }, { id: 'b', label: 'B' }]} onChange={setCurve} />
        <div className="curve-wrap">
          <CurveEditor points={g.curves[curve]} color={curveColor} onChange={(pts: CurvePoint[]) => setG((cur) => ({ curves: { ...cur.curves, [curve]: pts } }), `curve-${curve}`)} />
        </div>
        <button className="link small" onClick={() => setG((cur) => ({ curves: { ...cur.curves, [curve]: [[0, 0], [1, 1]] } }), 'curve-reset')}>Reset curve</button>
      </Section>
      <Section title="HSL" collapsed>
        <div className="hsl-swatches">
          {HSL_RANGES.map((r) => (
            <button key={r} className={`hsl-swatch ${hsl === r ? 'on' : ''}`} style={{ background: `hsl(${HSL_HUES[r]} 80% 55%)` }} title={label(r)} onClick={() => setHsl(r)} />
          ))}
        </div>
        <Slider label="Hue" value={h.h} min={-60} max={60} step={1} format={deg} reset={0} onChange={(v) => setG((cur) => ({ hsl: { ...cur.hsl, [hsl]: { ...h, h: v } } }), `hsl-${hsl}-h`)} />
        <Slider label="Saturation" value={h.s} min={-1} max={1} format={signed} reset={0} onChange={(v) => setG((cur) => ({ hsl: { ...cur.hsl, [hsl]: { ...h, s: v } } }), `hsl-${hsl}-s`)} />
        <Slider label="Lightness" value={h.l} min={-1} max={1} format={signed} reset={0} onChange={(v) => setG((cur) => ({ hsl: { ...cur.hsl, [hsl]: { ...h, l: v } } }), `hsl-${hsl}-l`)} />
      </Section>
      <Section title="Detail" collapsed={!g.vignette && !g.sharpen}>
        <Slider label="Sharpen" value={g.sharpen} min={0} max={1} format={pct} reset={0} onChange={(v) => setG({ sharpen: v }, 'sharp')} />
        <Slider label="Vignette" value={g.vignette} min={0} max={1} format={pct} reset={0} onChange={(v) => setG({ vignette: v }, 'vig')} />
      </Section>
      <Section title="LUT" collapsed={!g.lut}>
        {g.lut ? (
          <>
            <div className="row"><span className="ellipsis small">{g.lut.name}</span><button className="link small" onClick={() => setG({ lut: undefined }, 'lut-rm')}>Remove</button></div>
            <Slider label="Strength" value={g.lut.intensity} min={0} max={1} format={pct} reset={1} onChange={(v) => setG((cur) => ({ lut: { ...cur.lut!, intensity: v } }), 'lut-i')} />
          </>
        ) : (
          <button className="btn small ghost" onClick={async () => {
            const l = await window.vanta.pickLut()
            if (l) setG({ lut: { path: l.path, name: l.name, intensity: 1 } }, 'lut')
          }}>Load .cube LUT…</button>
        )}
      </Section>
      {clip.kind === 'media' && others.length > 0 && (
        <Section title="Match colour" collapsed>
          <p className="dim small">Makes the selected clips look like a reference shot.</p>
          <div className="row">
            <select className="input" value={ref} onChange={(e) => setRef(e.target.value)}>
              <option value="">Reference clip…</option>
              {others.map((c, i) => <option key={c.id} value={c.id}>{i + 1}. {findAsset(project, c.assetId)?.name} @ {c.start.toFixed(1)}s</option>)}
            </select>
            <button className="btn small" disabled={!ref} onClick={() => void matchColor(ref)}>Match</button>
          </div>
          {g.match && <button className="link small" onClick={() => setG({ match: undefined }, 'match-rm')}>Remove match</button>}
        </Section>
      )}
    </>
  )
}

// ---------- Effects ----------

const BG_MODES: { id: BackgroundFx['mode'] | 'none'; label: string }[] = [
  { id: 'none', label: 'Off' },
  { id: 'blur', label: 'Blur' },
  { id: 'dim', label: 'Dim' },
  { id: 'color', label: 'Colour' },
  { id: 'remove', label: 'Remove' }
]

/** Person segmentation: blur, dim, replace or remove what's behind them. */
function BackgroundSection({ clip, asset, upd }: { clip: Clip; asset: Asset; upd: Upd }) {
  const [busy, setBusy] = useState(false)
  const bg = clip.background
  const setMode = async (mode: BackgroundFx['mode'] | 'none'): Promise<void> => {
    if (mode === 'none') return upd({ background: undefined }, 'bg-off')
    const amount = mode === 'blur' ? 24 : mode === 'dim' ? 0.6 : (bg?.amount ?? DEFAULT_BACKGROUND.amount)
    upd((c) => ({ background: { ...DEFAULT_BACKGROUND, ...c.background, mode, amount: c.background?.mode === mode ? c.background.amount : amount } }), 'bg-mode')
    if (!asset.matte) {
      setBusy(true)
      try {
        await ensureMatte(asset)
      } catch (e) {
        if ((e as Error).message !== 'Cancelled') S().notify(`Couldn’t find the person: ${(e as Error).message}`, 'error')
        upd({ background: undefined }, 'bg-off')
      } finally {
        setBusy(false)
      }
    }
  }
  return (
    <Section title="Background" right={busy ? <span className="spinner" /> : undefined}>
      <Seg value={bg?.mode ?? 'none'} options={BG_MODES} onChange={(v) => void setMode(v)} />
      {bg?.mode === 'blur' && <Slider label="Blur" value={bg.amount} min={4} max={80} step={1} format={(v) => v.toFixed(0)} reset={24} onChange={(v) => upd((c) => ({ background: { ...c.background!, amount: v } }), 'bg-amt')} />}
      {bg?.mode === 'dim' && <Slider label="Darken" value={bg.amount} min={0.1} max={1} format={pct} reset={0.6} onChange={(v) => upd((c) => ({ background: { ...c.background!, amount: v } }), 'bg-amt')} />}
      {bg?.mode === 'color' && (
        <div className="row colors">
          <label>Colour <input type="color" value={bg.color} onChange={(e) => upd((c) => ({ background: { ...c.background!, color: e.target.value } }), 'bg-c')} /></label>
        </div>
      )}
      {bg?.mode === 'remove' && <p className="small dim">Tracks below show through — put a picture or video under this clip.</p>}
      {!bg && <p className="small dim">Finds the person in each frame on your Mac (once per video, about real time).</p>}
    </Section>
  )
}

const DEFAULT_MASK: Mask = { shape: 'ellipse', x: 0.5, y: 0.5, w: 0.6, h: 0.6, radius: 0.05, feather: 0.05, invert: false }

function EffectsTab({ clip, upd }: { clip: Clip; upd: Upd }) {
  const project = useStore((s) => s.project)
  const eyedropper = useStore((s) => s.eyedropper)
  const asset = findAsset(project, clip.assetId)
  const isVideo = clip.kind === 'media' && asset?.kind === 'video'
  const isMedia = clip.kind === 'media'
  const m = clip.mask
  const setMask = (patch: Partial<Mask>, key: string): void => upd((c) => ({ mask: { ...(c.mask ?? DEFAULT_MASK), ...patch } }), key)
  const ch = clip.chroma
  return (
    <>
      {isVideo && asset && <BackgroundSection clip={clip} asset={asset} upd={upd} />}
      <Section title="Blur">
        <Slider label="Blur" value={clip.blur ?? 0} min={0} max={40} step={0.5} format={(v) => v.toFixed(1)} reset={0} onChange={(v) => upd({ blur: v || undefined }, 'blur')} />
      </Section>
      {isMedia && (
        <Section title="Green screen" right={ch ? <button className="link small" onClick={() => upd({ chroma: undefined }, 'chroma-off')}>Remove</button> : undefined}>
          {!ch ? (
            <div className="row">
              <button className="btn small ghost" onClick={() => upd({ chroma: { color: '#00ff00', similarity: 0.3, blend: 0.1 } }, 'chroma')}>Remove green</button>
              <button className="btn small ghost" onClick={() => upd({ chroma: { color: '#0000ff', similarity: 0.3, blend: 0.1 } }, 'chroma')}>Remove blue</button>
            </div>
          ) : (
            <>
              <div className="row colors">
                <label>Key colour <input type="color" value={ch.color} onChange={(e) => upd((c) => ({ chroma: { ...c.chroma!, color: e.target.value } }), 'chroma-c')} /></label>
                <button className={`btn small ${eyedropper === clip.id ? 'on' : 'ghost'}`} title="Click the preview to pick the background colour" onClick={() => S().set({ eyedropper: eyedropper === clip.id ? null : clip.id })}>
                  <Icon name="droplet" /> Pick
                </button>
              </div>
              <Slider label="Strength" value={ch.similarity} min={0.01} max={0.8} format={pct} onChange={(v) => upd((c) => ({ chroma: { ...c.chroma!, similarity: v } }), 'chroma-s')} />
              <Slider label="Softness" value={ch.blend} min={0} max={0.5} format={pct} onChange={(v) => upd((c) => ({ chroma: { ...c.chroma!, blend: v } }), 'chroma-b')} />
            </>
          )}
        </Section>
      )}
      {isMedia && (
        <Section title="Mask" right={m ? <button className="link small" onClick={() => upd({ mask: undefined }, 'mask-off')}>Remove</button> : undefined}>
          <Seg
            value={m?.shape ?? 'none'}
            options={[{ id: 'none', label: 'None' }, { id: 'ellipse', label: 'Circle' }, { id: 'rect', label: 'Rectangle' }]}
            onChange={(v) => (v === 'none' ? upd({ mask: undefined }, 'mask-off') : setMask({ shape: v as Mask['shape'] }, 'mask-shape'))}
          />
          {m && (
            <>
              <Slider label="Centre X" value={m.x} min={0} max={1} format={pct} reset={0.5} onChange={(v) => setMask({ x: v }, 'mx')} />
              <Slider label="Centre Y" value={m.y} min={0} max={1} format={pct} reset={0.5} onChange={(v) => setMask({ y: v }, 'my')} />
              <Slider label="Width" value={m.w} min={0.02} max={1.5} format={pct} onChange={(v) => setMask({ w: v }, 'mw')} />
              <Slider label="Height" value={m.h} min={0.02} max={1.5} format={pct} onChange={(v) => setMask({ h: v }, 'mh')} />
              {m.shape === 'rect' && <Slider label="Corners" value={m.radius} min={0} max={0.5} format={pct} onChange={(v) => setMask({ radius: v }, 'mr')} />}
              <Slider label="Feather" value={m.feather} min={0} max={0.3} format={pct} onChange={(v) => setMask({ feather: v }, 'mf')} />
              <label className="check"><input type="checkbox" checked={m.invert} onChange={(e) => setMask({ invert: e.target.checked }, 'mi')} /> Invert (cut a hole)</label>
            </>
          )}
        </Section>
      )}
      {isVideo && (
        <Section title="Clip tools">
          <div className="chip-grid">
            <button className="chip" onClick={() => void deriveClip('stabilize')}><Icon name="frame" size={13} /> {asset?.derivedFrom?.kind === 'stabilize' ? 'Remove stabilisation' : 'Stabilise'}</button>
            <button className="chip" onClick={() => void deriveClip('reverse')}><Icon name="reverse" size={13} /> {asset?.derivedFrom?.kind === 'reverse' ? 'Un-reverse' : 'Reverse'}</button>
            <button className="chip" onClick={() => freezeFrame(2)}><Icon name="freeze" size={13} /> Freeze frame</button>
          </div>
        </Section>
      )}
    </>
  )
}

// ---------- Audio ----------

function AudioTab({ clip, upd }: { clip: Clip; upd: Upd }) {
  const project = useStore((s) => s.project)
  const asset = findAsset(project, clip.assetId)
  const fx = clip.audioFx ?? DEFAULT_AUDIO_FX
  const setFx = (patch: Partial<AudioFx>, key: string): void => upd((c) => ({ audioFx: { ...(c.audioFx ?? DEFAULT_AUDIO_FX), ...patch } }), key)
  const [listening, setListening] = useState<'idle' | 'busy' | 'playing'>('idle')
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => audio.current?.pause(), [])
  const listen = async (): Promise<void> => {
    if (!asset) return
    if (listening === 'playing') {
      audio.current?.pause()
      setListening('idle')
      return
    }
    setListening('busy')
    try {
      const st = useStore.getState()
      const local = Math.max(0, Math.min(clip.out - clip.in, (st.playhead - clip.start) * clip.speed))
      const path = await window.vanta.previewAudio(asset, clip.in + local, 6, fx)
      const el = new Audio(window.vanta.mediaUrl(path))
      el.volume = Math.min(1, clip.volume)
      el.onended = () => setListening('idle')
      audio.current = el
      await el.play()
      setListening('playing')
    } catch (e) {
      setListening('idle')
      S().notify(`Could not preview: ${(e as Error).message}`, 'error')
    }
  }
  const isVideo = asset?.kind === 'video'
  return (
    <>
      <Section title="Volume">
        <KeySlider clip={clip} prop="volume" label="Volume" min={0} max={2} format={pct} reset={1} />
        <label className="check"><input type="checkbox" checked={clip.muted} onChange={(e) => upd({ muted: e.target.checked }, 'mute')} /> Mute clip</label>
        {isVideo && (
          <button className="btn small ghost" onClick={clip.linkId ? unlink : detachAudio}>
            <Icon name="link" /> {clip.linkId ? 'Unlink audio' : 'Detach audio (for J/L cuts)'}
          </button>
        )}
      </Section>
      <Section title="Voice">
        <label className="check"><input type="checkbox" checked={fx.denoise} onChange={(e) => setFx({ denoise: e.target.checked }, 'dn')} /> Remove background noise</label>
        <label className="check"><input type="checkbox" checked={fx.enhance} onChange={(e) => setFx({ enhance: e.target.checked }, 'enh')} /> Enhance voice (clarity + level)</label>
        <label className="check"><input type="checkbox" checked={fx.compressor} onChange={(e) => setFx({ compressor: e.target.checked }, 'comp')} /> Compressor (even out loud and quiet)</label>
      </Section>
      <Section title="Equaliser">
        <Slider label="Bass" value={fx.eqLow} min={-12} max={12} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} reset={0} onChange={(v) => setFx({ eqLow: v }, 'eql')} />
        <Slider label="Mids" value={fx.eqMid} min={-12} max={12} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} reset={0} onChange={(v) => setFx({ eqMid: v }, 'eqm')} />
        <Slider label="Treble" value={fx.eqHigh} min={-12} max={12} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} reset={0} onChange={(v) => setFx({ eqHigh: v }, 'eqh')} />
      </Section>
      {(fx.denoise || fx.enhance || fx.compressor) && (
        <Section title="Preview">
          <p className="dim small">Noise removal and compression are applied on export. Listen to 6 seconds from the playhead with them on:</p>
          <button className="btn small" disabled={listening === 'busy'} onClick={listen}>
            <Icon name={listening === 'playing' ? 'pause' : 'play'} /> {listening === 'busy' ? 'Rendering…' : listening === 'playing' ? 'Stop' : 'Listen'}
          </button>
        </Section>
      )}
    </>
  )
}

// ---------- Clip inspector ----------

const TAB_LABEL: Record<InspectorTab, string> = { video: 'Video', text: 'Text', animate: 'Animate', color: 'Colour', effects: 'Effects', audio: 'Audio' }

function tabsFor(clip: Clip, assetKind?: string): InspectorTab[] {
  if (clip.kind === 'text') return ['text', 'video', 'animate']
  if (clip.kind === 'shape') return ['video', 'animate', 'effects']
  if (clip.kind === 'adjustment') return ['color', 'effects']
  if (assetKind === 'audio') return ['audio']
  if (assetKind === 'image') return ['video', 'animate', 'color', 'effects']
  return ['video', 'animate', 'color', 'effects', 'audio']
}

/** Kind of the last clip shown, kept across selections. */
const lastKindStore: { current: string | null } = { current: null }

function ClipInspector({ clip }: { clip: Clip }) {
  const lastKind = lastKindStore
  const project = useStore((s) => s.project)
  const tab = useStore((s) => s.inspectorTab)
  const asset = findAsset(project, clip.assetId)
  const tabs = tabsFor(clip, asset?.kind)
  const active = tabs.includes(tab) ? tab : tabs[0]
  // Selecting a different kind of clip opens its main tab (Text for text, Video for video...).
  const kindKey = clip.kind === 'media' ? asset?.kind ?? 'media' : clip.kind
  useEffect(() => {
    if (lastKind.current !== kindKey) {
      lastKind.current = kindKey
      S().set({ inspectorTab: tabs[0] })
    }
  }, [kindKey])
  const upd: Upd = (patch, key) => S().updateClip(clip.id, patch, key)
  const kindLabel = clip.kind === 'media' ? asset?.kind ?? 'clip' : clip.kind
  const name = clip.kind === 'media' ? asset?.name : clip.kind === 'text' ? clip.text?.content : clip.kind === 'adjustment' ? 'Adjustment layer' : clip.label ?? 'Shape'
  return (
    <>
      <div className="insp-title">
        <div className="mono dim small">{kindLabel.toUpperCase()}{asset?.derivedFrom ? ` · ${asset.derivedFrom.kind === 'reverse' ? 'REVERSED' : 'STABILISED'}` : ''}{clip.freeze ? ' · FREEZE' : ''}</div>
        <div className="ellipsis">{name}</div>
      </div>
      {tabs.length > 1 && (
        <div className="insp-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" aria-selected={active === t} className={active === t ? 'on' : ''} onClick={() => S().set({ inspectorTab: t })}>{TAB_LABEL[t]}</button>
          ))}
        </div>
      )}
      {active === 'video' && <VideoTab clip={clip} upd={upd} />}
      {active === 'text' && <TextTab clip={clip} upd={upd} />}
      {active === 'animate' && <AnimateTab clip={clip} upd={upd} />}
      {active === 'color' && <ColorTab clip={clip} upd={upd} />}
      {active === 'effects' && <EffectsTab clip={clip} upd={upd} />}
      {active === 'audio' && <AudioTab clip={clip} upd={upd} />}
    </>
  )
}

function MultiInspector({ clips }: { clips: Clip[] }) {
  const media = clips.filter((c) => c.kind === 'media')
  const ids = clips.map((c) => c.id)
  const set = (fn: (c: Clip) => Partial<Clip>, label: string): void =>
    S().commit((p) => ({ ...p, clips: p.clips.map((c) => (ids.includes(c.id) ? { ...c, ...fn(c) } : c)) }), { label })
  return (
    <>
      <Section title={`${clips.length} clips selected`}>
        <p className="dim small">Changes here apply to every selected clip.</p>
        <Slider label="Volume" value={media[0]?.volume ?? 1} min={0} max={2} format={pct} reset={1} onChange={(v) => S().commit((p) => ({ ...p, clips: p.clips.map((c) => (ids.includes(c.id) ? { ...c, volume: v } : c)) }), { coalesce: 'multi:vol' })} />
        <Slider label="Speed" value={media[0]?.speed ?? 1} min={0.1} max={8} step={0.05} format={(v) => `${v.toFixed(2)}×`} reset={1} onChange={(v) => S().commit((p) => ({ ...p, clips: p.clips.map((c) => (ids.includes(c.id) && c.kind === 'media' && !c.freeze ? { ...c, speed: v } : c)) }), { coalesce: 'multi:speed' })} />
        <div className="row">
          <button className="btn small ghost" onClick={() => set(() => ({ muted: true }), 'Mute')}>Mute all</button>
          <button className="btn small ghost" onClick={() => set(() => ({ fit: 'fill' }), 'Fill frame')}>Fill frame</button>
          <button className="btn small ghost" onClick={() => set(() => ({ fadeIn: 0.3, fadeOut: 0.3 }), 'Fades')}>Add fades</button>
        </div>
      </Section>
      <Section title="Looks">
        <div className="look-grid">
          {[...BUILTIN_LOOKS, ...savedLooks()].map((l) => <LookSwatch key={l.name} look={l} onApply={() => applyLook(l, ids)} />)}
        </div>
      </Section>
      <Section title="Transitions">
        <div className="row">
          <select className="input" id="multi-tr" defaultValue="crossfade">
            {TRANSITIONS.map((t) => <option key={t} value={t}>{label(t)}</option>)}
          </select>
          <button className="btn small" onClick={() => {
            const sel = (document.getElementById('multi-tr') as HTMLSelectElement).value as TransitionType
            const n = transitionAllCuts(sel, 0.5)
            S().notify(`Added ${n} transition${n === 1 ? '' : 's'}.`)
          }}>Add between clips</button>
        </div>
      </Section>
    </>
  )
}

function ProjectInspector() {
  const project = useStore((s) => s.project)
  const commit = useStore((s) => s.commit)
  const aspect = (Object.keys(ASPECT_PRESETS) as AspectKey[]).find((k) => ASPECT_PRESETS[k].width === project.settings.width && ASPECT_PRESETS[k].height === project.settings.height)
  const audio = project.audio ?? DEFAULT_PROJECT_AUDIO
  const setAudio = (patch: Partial<typeof audio>, key: string): void => commit((p) => ({ ...p, audio: { ...(p.audio ?? DEFAULT_PROJECT_AUDIO), ...patch } }), { coalesce: `audio:${key}` })
  return (
    <>
      <Section title="Project">
        <input className="input" value={project.name} onChange={(e) => commit((p) => ({ ...p, name: e.target.value }), { coalesce: 'name', label: 'Rename project' })} />
      </Section>
      <Section title="Format">
        <div className="aspect-grid">
          {(Object.keys(ASPECT_PRESETS) as AspectKey[]).map((k) => {
            const pr = ASPECT_PRESETS[k]
            return (
              <button key={k} className={`aspect ${aspect === k ? 'on' : ''}`} title={pr.label} onClick={() => commit((p) => ({ ...p, settings: { ...p.settings, width: pr.width, height: pr.height } }), { label: `Aspect ${k}` })}>
                <span className="aspect-box" style={{ aspectRatio: `${pr.width}/${pr.height}` }} />
                <span className="mono small">{k}</span>
              </button>
            )
          })}
        </div>
        <label className="field">
          <span>Frame rate</span>
          <select className="input" value={project.settings.fps} onChange={(e) => commit((p) => ({ ...p, settings: { ...p.settings, fps: Number(e.target.value) } }), { label: 'Frame rate' })}>
            {[24, 25, 30, 50, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
          </select>
        </label>
        <label className="field">
          <span>Background</span>
          <input type="color" value={project.settings.background} onChange={(e) => commit((p) => ({ ...p, settings: { ...p.settings, background: e.target.value } }), { coalesce: 'bg', label: 'Background' })} />
        </label>
      </Section>
      <Section title="Sound">
        <label className="field">
          <span>Loudness</span>
          <select className="input" value={audio.loudness ?? 'off'} onChange={(e) => setAudio({ loudness: e.target.value === 'off' ? null : Number(e.target.value) }, 'lufs')}>
            <option value="-14">−14 LUFS · Instagram, TikTok, YouTube</option>
            <option value="-16">−16 LUFS · podcasts</option>
            <option value="-23">−23 LUFS · broadcast</option>
            <option value="off">Off (keep as recorded)</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={audio.duck} onChange={(e) => setAudio({ duck: e.target.checked }, 'duck')} /> Lower music while someone talks</label>
        {audio.duck && <Slider label="Duck by" value={audio.duckAmount} min={0.1} max={0.95} format={pct} reset={0.6} onChange={(v) => setAudio({ duckAmount: v }, 'duckamt')} />}
      </Section>
      <p className="dim small pad">Select a clip on the timeline to edit it.</p>
    </>
  )
}

export function Inspector() {
  const clips = useStore(useShallow((s) => selectedClips(s)))
  return (
    <aside className="inspector">
      <div className="panel-head"><h3>{clips.length === 1 ? 'Clip' : clips.length > 1 ? 'Selection' : 'Project'}</h3></div>
      <div className="insp-scroll">{clips.length === 1 ? <ClipInspector clip={clips[0]} /> : clips.length > 1 ? <MultiInspector clips={clips} /> : <ProjectInspector />}</div>
    </aside>
  )
}
