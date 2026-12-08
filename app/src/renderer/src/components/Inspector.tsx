import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ASPECT_PRESETS, type AspectKey, type Clip, findAsset } from '@shared/model'
import { useStore, selectedClips } from '../store'
import { autoReframe } from '../ai/reframe'

export function Slider({ label, value, min, max, step = 0.01, onChange, format }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return (
    <label className="field slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => onChange((min + max) / 2 === 0 ? 0 : value)} />
      <span className="mono val">{format ? format(value) : value.toFixed(2)}</span>
    </label>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="insp-section">
      <h4>{title}</h4>
      {children}
    </section>
  )
}

function ClipInspector({ clip }: { clip: Clip }) {
  const project = useStore((s) => s.project)
  const upd = (patch: Partial<Clip> | ((c: Clip) => Partial<Clip>), key: string): void => useStore.getState().updateClip(clip.id, patch, key)
  const asset = findAsset(project, clip.assetId)
  const [busy, setBusy] = useState(false)
  const pct = (v: number): string => `${Math.round(v * 100)}%`

  if (clip.kind === 'text' && clip.text) {
    const st = clip.text.style
    const setStyle = (patch: Partial<typeof st>, key: string): void => upd((c) => ({ text: { content: c.text!.content, style: { ...c.text!.style, ...patch } } }), key)
    return (
      <>
        <Section title="Text">
          <textarea className="input" rows={3} value={clip.text.content} onChange={(e) => upd((c) => ({ text: { ...c.text!, content: e.target.value }, label: e.target.value }), 'content')} />
          <div className="row">
            <select className="input" value={st.font} onChange={(e) => setStyle({ font: e.target.value }, 'font')}>
              {['Inter', 'Montserrat', 'Poppins'].map((f) => <option key={f}>{f}</option>)}
            </select>
            <button className={`btn small ${st.bold ? 'on' : ''}`} onClick={() => setStyle({ bold: !st.bold }, 'bold')}>Bold</button>
          </div>
          <Slider label="Size" value={st.size} min={20} max={220} step={1} onChange={(v) => setStyle({ size: v }, 'size')} format={(v) => `${v}`} />
          <div className="row colors">
            <label>Fill <input type="color" value={st.color} onChange={(e) => setStyle({ color: e.target.value }, 'color')} /></label>
            <label>Outline <input type="color" value={st.stroke} onChange={(e) => setStyle({ stroke: e.target.value }, 'stroke')} /></label>
            <label>
              Box <input type="checkbox" checked={!!st.background} onChange={(e) => setStyle({ background: e.target.checked ? '#000000' : null }, 'bgon')} />
              {st.background && <input type="color" value={st.background} onChange={(e) => setStyle({ background: e.target.value }, 'bg')} />}
            </label>
          </div>
          <Slider label="Outline" value={st.strokeWidth} min={0} max={14} step={1} onChange={(v) => setStyle({ strokeWidth: v }, 'sw')} format={(v) => `${v}`} />
        </Section>
        <Section title="Position">
          <Slider label="X" value={clip.transform.x} min={-0.5} max={0.5} onChange={(v) => upd((c) => ({ transform: { ...c.transform, x: v } }), 'x')} format={pct} />
          <Slider label="Y" value={clip.transform.y} min={-0.5} max={0.5} onChange={(v) => upd((c) => ({ transform: { ...c.transform, y: v } }), 'y')} format={pct} />
          <Slider label="Rotate" value={clip.transform.rotation} min={-45} max={45} step={1} onChange={(v) => upd((c) => ({ transform: { ...c.transform, rotation: v } }), 'rot')} format={(v) => `${v}°`} />
        </Section>
        <Section title="Animation">
          <Slider label="Fade in" value={clip.fadeIn} min={0} max={2} step={0.05} onChange={(v) => upd({ fadeIn: v }, 'fi')} format={(v) => `${v.toFixed(2)}s`} />
          <Slider label="Fade out" value={clip.fadeOut} min={0} max={2} step={0.05} onChange={(v) => upd({ fadeOut: v }, 'fo')} format={(v) => `${v.toFixed(2)}s`} />
        </Section>
      </>
    )
  }

  const hasVideo = asset?.kind !== 'audio'
  return (
    <>
      <div className="insp-title">
        <div className="mono dim small">{asset?.kind?.toUpperCase()}</div>
        <div className="ellipsis">{asset?.name}</div>
      </div>
      {hasVideo && (
        <Section title="Frame">
          <div className="seg">
            {(['fill', 'fit'] as const).map((f) => (
              <button key={f} className={clip.fit === f ? 'on' : ''} onClick={() => upd({ fit: f }, 'fit')}>{f === 'fill' ? 'Fill' : 'Fit'}</button>
            ))}
          </div>
          <Slider label="Scale" value={clip.transform.scale} min={0.1} max={3} onChange={(v) => upd((c) => ({ transform: { ...c.transform, scale: v } }), 'scale')} format={pct} />
          <Slider label="X" value={clip.transform.x} min={-1} max={1} onChange={(v) => upd((c) => ({ transform: { ...c.transform, x: v } }), 'x')} format={pct} />
          <Slider label="Y" value={clip.transform.y} min={-1} max={1} onChange={(v) => upd((c) => ({ transform: { ...c.transform, y: v } }), 'y')} format={pct} />
          <Slider label="Rotate" value={clip.transform.rotation} min={-180} max={180} step={1} onChange={(v) => upd((c) => ({ transform: { ...c.transform, rotation: v } }), 'rot')} format={(v) => `${v}°`} />
          {asset && asset.kind === 'video' && asset.width / asset.height > project.settings.width / project.settings.height + 0.05 && (
            <div className="reframe">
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
                Auto-reframe (follow faces)
              </label>
              {busy && <div className="dim small">Tracking faces…</div>}
            </div>
          )}
        </Section>
      )}
      <Section title="Timing">
        <Slider label="Speed" value={clip.speed} min={0.25} max={4} step={0.05} onChange={(v) => upd({ speed: v }, 'speed')} format={(v) => `${v.toFixed(2)}×`} />
        <Slider label="Fade in" value={clip.fadeIn} min={0} max={3} step={0.05} onChange={(v) => upd({ fadeIn: v }, 'fi')} format={(v) => `${v.toFixed(2)}s`} />
        <Slider label="Fade out" value={clip.fadeOut} min={0} max={3} step={0.05} onChange={(v) => upd({ fadeOut: v }, 'fo')} format={(v) => `${v.toFixed(2)}s`} />
      </Section>
      {asset?.hasAudio && (
        <Section title="Audio">
          <Slider label="Volume" value={clip.volume} min={0} max={1} onChange={(v) => upd({ volume: v }, 'vol')} format={pct} />
          <label className="check"><input type="checkbox" checked={clip.muted} onChange={(e) => upd({ muted: e.target.checked }, 'mute')} /> Mute clip</label>
        </Section>
      )}
      {hasVideo && (
        <Section title="Colour">
          <Slider label="Brightness" value={clip.filters.brightness} min={-0.5} max={0.5} onChange={(v) => upd((c) => ({ filters: { ...c.filters, brightness: v } }), 'br')} />
          <Slider label="Contrast" value={clip.filters.contrast} min={0.5} max={1.8} onChange={(v) => upd((c) => ({ filters: { ...c.filters, contrast: v } }), 'ct')} />
          <Slider label="Saturation" value={clip.filters.saturation} min={0} max={2.5} onChange={(v) => upd((c) => ({ filters: { ...c.filters, saturation: v } }), 'sat')} />
          <button className="btn small ghost" onClick={() => upd({ filters: { brightness: 0, contrast: 1, saturation: 1 } }, 'reset')}>Reset colour</button>
        </Section>
      )}
    </>
  )
}

function ProjectInspector() {
  const project = useStore((s) => s.project)
  const commit = useStore((s) => s.commit)
  const aspect = (Object.keys(ASPECT_PRESETS) as AspectKey[]).find((k) => ASPECT_PRESETS[k].width === project.settings.width && ASPECT_PRESETS[k].height === project.settings.height)
  return (
    <>
      <Section title="Project">
        <input className="input" value={project.name} onChange={(e) => commit((p) => ({ ...p, name: e.target.value }), { coalesce: 'name' })} />
      </Section>
      <Section title="Format">
        <div className="aspect-grid">
          {(Object.keys(ASPECT_PRESETS) as AspectKey[]).map((k) => {
            const pr = ASPECT_PRESETS[k]
            return (
              <button key={k} className={`aspect ${aspect === k ? 'on' : ''}`} onClick={() => commit((p) => ({ ...p, settings: { ...p.settings, width: pr.width, height: pr.height } }))}>
                <span className="aspect-box" style={{ aspectRatio: `${pr.width}/${pr.height}` }} />
                <span className="mono small">{k}</span>
              </button>
            )
          })}
        </div>
        <label className="field">
          <span>Frame rate</span>
          <select className="input" value={project.settings.fps} onChange={(e) => commit((p) => ({ ...p, settings: { ...p.settings, fps: Number(e.target.value) } }))}>
            {[24, 25, 30, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
          </select>
        </label>
        <label className="field">
          <span>Background</span>
          <input type="color" value={project.settings.background} onChange={(e) => commit((p) => ({ ...p, settings: { ...p.settings, background: e.target.value } }), { coalesce: 'bg' })} />
        </label>
      </Section>
      <p className="dim small pad">Select a clip on the timeline to edit it.</p>
    </>
  )
}

export function Inspector() {
  const clips = useStore(useShallow((s) => selectedClips(s)))
  return (
    <aside className="inspector">
      <div className="panel-head"><h3>{clips.length === 1 ? 'Clip' : clips.length > 1 ? `${clips.length} clips` : 'Project'}</h3></div>
      <div className="insp-scroll">{clips.length === 1 ? <ClipInspector clip={clips[0]} /> : <ProjectInspector />}</div>
    </aside>
  )
}
