// Inspector building blocks: sliders (with keyframe buttons), colour wheels, curve editor.
import { useRef, useState } from 'react'
import type { AnimProp, Clip, CurvePoint, Rgb } from '@shared/model'
import { rgbToWheel, wheelToRgb, curveLut } from '@shared/grade'
import { hasKeys } from '@shared/anim'
import { useStore } from '../store'
import { jumpKey, keyAt, setProp, toggleKey, valueAt } from '../editing'
import { Icon } from './Icon'

export function Slider({
  label, value, min, max, step = 0.01, onChange, format, reset
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  format?: (v: number) => string
  /** Value restored on double-click. */
  reset?: number
}) {
  return (
    <label className="field slider">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.max(min, Math.min(max, value))}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => reset !== undefined && onChange(reset)}
        title={reset !== undefined ? 'Double-click to reset' : undefined}
      />
      <span className="mono val">{format ? format(value) : value.toFixed(2)}</span>
    </label>
  )
}

/** A slider for an animatable property: diamond adds/removes a keyframe at the playhead. */
export function KeySlider({
  clip, prop, label, min, max, step = 0.01, format, reset
}: {
  clip: Clip
  prop: AnimProp
  label: string
  min: number
  max: number
  step?: number
  format?: (v: number) => string
  reset?: number
}) {
  // Re-render as the playhead moves so animated values follow.
  useStore((s) => (hasKeys(clip, prop) ? s.playhead : 0))
  const animated = hasKeys(clip, prop)
  const on = animated && keyAt(clip, prop)
  const v = valueAt(clip, prop)
  return (
    <div className="kslider">
      <Slider label={label} value={v} min={min} max={max} step={step} format={format} reset={reset} onChange={(x) => setProp(clip.id, prop, x)} />
      <div className="kf-buttons">
        {animated && <button className="kf-nav" title="Previous keyframe" onClick={() => jumpKey(clip.id, -1, prop)}><Icon name="back" size={11} /></button>}
        <button
          className={`kf-toggle ${on ? 'on' : animated ? 'animated' : ''}`}
          title={on ? 'Remove keyframe' : animated ? 'Add keyframe here' : 'Animate: add a keyframe at the playhead'}
          onClick={() => toggleKey(clip.id, prop)}
        >
          <Icon name="diamond" size={12} />
        </button>
        {animated && <button className="kf-nav" title="Next keyframe" onClick={() => jumpKey(clip.id, 1, prop)}><Icon name="fwd" size={11} /></button>}
      </div>
    </div>
  )
}

export function Section({ title, children, right, collapsed: start = false }: { title: string; children: React.ReactNode; right?: React.ReactNode; collapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(start)
  return (
    <section className={`insp-section ${collapsed ? 'collapsed' : ''}`}>
      <div className="insp-section-head">
        <button className="insp-section-toggle" onClick={() => setCollapsed(!collapsed)}>
          <Icon name={collapsed ? 'fwd' : 'chevronDown'} size={12} />
          <h4>{title}</h4>
        </button>
        {right}
      </div>
      {!collapsed && <div className="insp-section-body">{children}</div>}
    </section>
  )
}

export function Seg<T extends string | number>({ value, options, onChange }: { value: T; options: { id: T; label: string; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={String(o.id)} className={value === o.id ? 'on' : ''} title={o.title} onClick={() => onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  )
}

/** Colour wheel for lift / gamma / gain: drag the puck, double-click to reset. */
export function ColorWheel({ label, value, onChange }: { label: string; value: Rgb; onChange: (v: Rgb) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const { angle, amount } = rgbToWheel(value)
  const R = 38
  const a = (angle * Math.PI) / 180
  // Red at the top-right, like most grading tools: draw angle 0 at -30° from the top.
  const px = R + Math.cos(a - Math.PI / 2 + Math.PI / 6) * amount * R
  const py = R + Math.sin(a - Math.PI / 2 + Math.PI / 6) * amount * R
  const set = (e: React.PointerEvent): void => {
    const r = ref.current!.getBoundingClientRect()
    const dx = e.clientX - r.left - R
    const dy = e.clientY - r.top - R
    const amt = Math.min(1, Math.hypot(dx, dy) / R)
    const ang = ((Math.atan2(dy, dx) + Math.PI / 2 - Math.PI / 6) * 180) / Math.PI
    onChange(wheelToRgb((ang + 360) % 360, amt * 0.5))
  }
  return (
    <div className="wheel-wrap">
      <div
        ref={ref}
        className="wheel"
        style={{ width: R * 2, height: R * 2 }}
        onPointerDown={(e) => {
          ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
          set(e)
        }}
        onPointerMove={(e) => e.buttons && set(e)}
        onDoubleClick={() => onChange({ r: 0, g: 0, b: 0 })}
        title="Drag to tint · double-click to reset"
      >
        <div className="wheel-puck" style={{ left: px, top: py }} />
      </div>
      <span className="small dim">{label}</span>
    </div>
  )
}

/** Curve editor: click to add a point, drag to move, double-click a point to remove it. */
export function CurveEditor({ points, color, onChange }: { points: CurvePoint[]; color: string; onChange: (p: CurvePoint[]) => void }) {
  const S = 180
  const ref = useRef<SVGSVGElement>(null)
  const dragging = useRef<number | null>(null)
  const lut = curveLut(points, 64)
  const path = Array.from(lut, (v, i) => `${i ? 'L' : 'M'}${((i / 63) * S).toFixed(1)},${((1 - Math.max(0, Math.min(1, v))) * S).toFixed(1)}`).join('')
  const at = (e: React.PointerEvent): CurvePoint => {
    const r = ref.current!.getBoundingClientRect()
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))]
  }
  const sorted = (p: CurvePoint[]): CurvePoint[] => [...p].sort((a, b) => a[0] - b[0])
  return (
    <svg
      ref={ref}
      className="curve"
      viewBox={`0 0 ${S} ${S}`}
      width={S}
      height={S}
      onPointerDown={(e) => {
        ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
        const [x, y] = at(e)
        const hit = points.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.06)
        if (hit >= 0) dragging.current = hit
        else {
          const next = sorted([...points, [x, y]])
          dragging.current = next.findIndex((p) => p[0] === x && p[1] === y)
          onChange(next)
        }
      }}
      onPointerMove={(e) => {
        const i = dragging.current
        if (i === null || !e.buttons) return
        let [x, y] = at(e)
        // Keep points in order and the end points at the edges.
        if (i === 0) x = Math.min(x, points[1]?.[0] - 0.01)
        else if (i === points.length - 1) x = Math.max(x, points[i - 1][0] + 0.01)
        else x = Math.max(points[i - 1][0] + 0.01, Math.min(points[i + 1][0] - 0.01, x))
        onChange(points.map((p, j) => (j === i ? [x, y] : p)))
      }}
      onPointerUp={() => (dragging.current = null)}
      onDoubleClick={(e) => {
        const [x, y] = at(e as unknown as React.PointerEvent)
        const hit = points.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.06)
        if (hit > 0 && hit < points.length - 1) onChange(points.filter((_, j) => j !== hit))
      }}
    >
      {[0.25, 0.5, 0.75].map((g) => (
        <g key={g} className="curve-grid">
          <line x1={g * S} y1={0} x2={g * S} y2={S} />
          <line x1={0} y1={g * S} x2={S} y2={g * S} />
        </g>
      ))}
      <line className="curve-diag" x1={0} y1={S} x2={S} y2={0} />
      <path d={path} fill="none" stroke={color} strokeWidth={2} />
      {points.map(([x, y], i) => (
        <circle key={i} cx={x * S} cy={(1 - y) * S} r={5} fill="#111" stroke={color} strokeWidth={2} />
      ))}
    </svg>
  )
}

export const pct = (v: number): string => `${Math.round(v * 100)}%`
export const secs = (v: number): string => `${v.toFixed(2)}s`
export const deg = (v: number): string => `${Math.round(v)}°`
export const signed = (v: number): string => `${v > 0 ? '+' : ''}${v.toFixed(2)}`
