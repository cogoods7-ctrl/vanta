import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type Asset, type Clip, type Project, type Track, type TransitionType, clipDuration, clipEnd, findAsset, projectDuration } from '@shared/model'
import { snapPoints, splitAt } from '@shared/timeline'
import { prevClip, transitionIn } from '@shared/anim'
import { addAssetToTimeline, deleteSelection, duplicateSelection, formatTime, splitAtPlayhead } from '../actions'
import {
  addMarker, addTrack, copy, deriveClip, detachAudio, expandSelection, freezeFrame, group, moveTrack, paste, pasteAttributes,
  removeMarker, removeTrack, renameTrack, setTransition, speedRamp, SPEED_RAMPS, ungroup, unlink, updateMarker
} from '../editing'
import { nestSelection, unnestClip } from '../nesting'
import { type MenuItem, type Tool, useStore } from '../store'
import { Icon } from './Icon'

const ROW_H: Record<Track['kind'], number> = { video: 58, audio: 44, text: 30 }
const HEADER_W = 150
const RULER_H = 26

type Drag =
  | { mode: 'move'; id: string; x0: number; y0: number; orig: Clip; others: Clip[]; solo: boolean }
  | { mode: 'trim-l' | 'trim-r'; id: string; x0: number; orig: Clip; ripple: boolean; after: Clip[] }
  | { mode: 'roll'; x0: number; left: Clip; right: Clip }
  | { mode: 'slip'; x0: number; orig: Clip }
  | { mode: 'slide'; x0: number; orig: Clip; prev?: Clip; next?: Clip }
  | { mode: 'scrub' }
  | { mode: 'marker'; id: string; x0: number; t0: number }

const TOOLS: { id: Tool; label: string; key: string; tip: string }[] = [
  { id: 'select', label: 'Select', key: 'V', tip: 'Select, move and trim' },
  { id: 'ripple', label: 'Ripple', key: 'B', tip: 'Trims push or pull everything after the clip' },
  { id: 'roll', label: 'Roll', key: 'N', tip: 'Drag a cut to move it between two clips' },
  { id: 'slip', label: 'Slip', key: 'Y', tip: 'Drag a clip to change which part of its source plays' },
  { id: 'slide', label: 'Slide', key: 'U', tip: 'Drag a clip between its neighbours' },
  { id: 'razor', label: 'Razor', key: 'C', tip: 'Click a clip to cut it' }
]

const imageCache = new Map<string, HTMLImageElement>()
function sprite(path: string, onLoad: () => void): HTMLImageElement {
  let img = imageCache.get(path)
  if (!img) {
    img = new Image()
    img.src = window.vanta.mediaUrl(path)
    imageCache.set(path, img)
  }
  if (!img.complete) img.addEventListener('load', onLoad, { once: true })
  return img
}

const ClipCanvas = memo(function ClipCanvas({ clip, asset, width, height, zoom }: { clip: Clip; asset?: Asset; width: number; height: number; zoom: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [, force] = useState(0)
  useLayoutEffect(() => {
    const cv = ref.current
    if (!cv || !asset) return
    const w = Math.max(1, Math.min(8000, Math.round(width)))
    cv.width = w
    cv.height = height
    const ctx = cv.getContext('2d')!
    ctx.clearRect(0, 0, w, height)
    const srcAt = (x: number): number => (clip.freeze ? clip.in : clip.in + (x / zoom) * clip.speed)
    const th = asset.thumbs
    if (th && asset.kind !== 'audio') {
      const img = sprite(th.path, () => force((n) => n + 1))
      if (img.complete && img.naturalWidth) {
        const tw = (th.tileWidth / th.tileHeight) * height
        for (let x = 0; x < w; x += tw) {
          const idx = Math.min(th.count - 1, Math.max(0, Math.floor(srcAt(x + tw / 2) / th.interval)))
          ctx.drawImage(img, idx * th.tileWidth, 0, th.tileWidth, th.tileHeight, x, 0, tw, height)
        }
      }
    }
    if (asset.waveform && asset.peaksPerSecond && !clip.freeze) {
      const pps = asset.peaksPerSecond
      const wf = asset.waveform
      const isAudio = asset.kind === 'audio' || clip.muted === false && !!clip.linkId
      const hh = isAudio ? height : height * 0.35
      ctx.fillStyle = clip.muted ? 'rgba(255,255,255,0.18)' : isAudio ? 'rgba(120, 214, 255, 0.85)' : 'rgba(255,255,255,0.55)'
      for (let x = 0; x < w; x++) {
        const a = Math.floor(srcAt(x) * pps)
        const b = Math.max(a + 1, Math.floor(srcAt(x + 1) * pps))
        let m = 0
        for (let i = a; i < b && i < wf.length; i++) if (wf[i] > m) m = wf[i]
        const v = Math.min(1, Math.sqrt(m)) * hh * Math.min(1.5, clip.volume)
        if (isAudio) ctx.fillRect(x, (height - v) / 2, 1, Math.max(1, v))
        else ctx.fillRect(x, height - v, 1, Math.max(1, v))
      }
    }
    // Beat markers on music.
    if (asset.beats?.length) {
      ctx.fillStyle = 'rgba(255, 212, 0, 0.8)'
      for (const b of asset.beats) {
        if (b < clip.in || b > clip.out) continue
        const x = ((b - clip.in) / clip.speed) * zoom
        ctx.fillRect(Math.round(x), 0, 1, 6)
      }
    }
  })
  return <canvas ref={ref} className="clip-canvas" style={{ width, height }} />
})

function ClipView({ clip, project, zoom, selected, height }: { clip: Clip; project: Project; zoom: number; selected: boolean; height: number }) {
  const asset = findAsset(project, clip.assetId)
  const w = clipDuration(clip) * zoom
  const label = clip.kind === 'text' ? clip.text?.content : clip.kind === 'shape' ? clip.label : clip.kind === 'adjustment' ? 'Adjustment' : asset?.name
  const kind = clip.kind === 'media' ? asset?.kind ?? 'video' : clip.kind
  const tr = transitionIn(project, clip)
  const keyTimes = selected && clip.keyframes ? [...new Set(Object.values(clip.keyframes).flatMap((ks) => (ks ?? []).map((k) => k.t)))] : []
  return (
    <div
      className={`clip clip-${kind} ${selected ? 'selected' : ''} ${clip.groupId ? 'grouped' : ''}`}
      data-clip={clip.id}
      style={{ left: clip.start * zoom, width: Math.max(2, w), height }}
    >
      {clip.kind === 'media' && <ClipCanvas clip={clip} asset={asset} width={w} height={height - 2} zoom={zoom} />}
      <div className="clip-label">
        {clip.linkId && <span className="clip-badge" title="Linked to its audio">⛓</span>}
        {clip.freeze && <span className="clip-badge">FREEZE</span>}
        {asset?.derivedFrom?.kind === 'reverse' && <span className="clip-badge">REV</span>}
        {asset?.derivedFrom?.kind === 'stabilize' && <span className="clip-badge">STAB</span>}
        {clip.speed !== 1 && !clip.freeze && <span className="clip-badge">{Math.round(clip.speed * 100) / 100}×</span>}
        {clip.reframe && <span className="clip-badge">AUTO</span>}
        {clip.kind === 'shape' && <span className="clip-badge">◼</span>}
        {label}
      </div>
      {clip.fadeIn > 0 && <div className="fade fade-in" style={{ width: clip.fadeIn * zoom }} />}
      {clip.fadeOut > 0 && <div className="fade fade-out" style={{ width: clip.fadeOut * zoom }} />}
      {tr > 0 && (
        <div className="transition-badge" style={{ width: Math.max(10, tr * zoom) }} title={`${clip.transition!.type} · ${tr.toFixed(2)}s`} data-transition={clip.id}>
          <span>⟋</span>
        </div>
      )}
      {keyTimes.map((t) => (
        <div key={t} className="kf-dot" style={{ left: t * zoom }} />
      ))}
      <div className="handle handle-l" data-handle="l" />
      <div className="handle handle-r" data-handle="r" />
    </div>
  )
}

export function Timeline() {
  const project = useStore((s) => s.project)
  const selection = useStore((s) => s.selection)
  const playhead = useStore((s) => s.playhead)
  const zoom = useStore((s) => s.zoom)
  const snapping = useStore((s) => s.snapping)
  const ripple = useStore((s) => s.rippleDelete)
  const magnetic = useStore((s) => s.magnetic)
  const tool = useStore((s) => s.tool)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headersRef = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [snapLine, setSnapLine] = useState<number | null>(null)
  const [hoverX, setHoverX] = useState<number | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)

  const duration = projectDuration(project)
  const contentW = (Math.max(duration, 10) + 20) * zoom
  const rows = useMemo(() => {
    let y = 0
    return project.tracks.map((t) => {
      const r = { track: t, y, h: ROW_H[t.kind] }
      y += r.h + 4
      return r
    })
  }, [project.tracks])

  const timeAt = useCallback((clientX: number): number => {
    const el = scrollRef.current!
    const rect = el.getBoundingClientRect()
    return Math.max(0, (clientX - rect.left + el.scrollLeft) / zoom)
  }, [zoom])

  const rowAt = (clientY: number): Track | undefined => {
    const el = scrollRef.current!
    const y = clientY - el.getBoundingClientRect().top + el.scrollTop - RULER_H
    return rows.find((r) => y >= r.y && y < r.y + r.h + 4)?.track
  }

  const snap = (t: number, exclude: string[]): number => {
    if (!snapping) return t
    const st = useStore.getState()
    const p = st.project
    const beats = p.clips.flatMap((c) => {
      const a = findAsset(p, c.assetId)
      return a?.beats ? a.beats.filter((b) => b >= c.in && b <= c.out).map((b) => c.start + (b - c.in) / c.speed) : []
    })
    const pts = [...snapPoints(p, exclude), st.playhead, ...(p.markers ?? []).map((m) => m.t), ...beats]
    const tol = 8 / zoom
    let best = t
    let bd = tol
    for (const x of pts) {
      const d = Math.abs(x - t)
      if (d < bd) {
        bd = d
        best = x
      }
    }
    setSnapLine(best !== t ? best : null)
    return best
  }

  const compatible = (c: Clip, t: Track): boolean => {
    if (c.kind === 'text') return t.kind === 'text' || t.kind === 'video'
    if (c.kind === 'shape' || c.kind === 'adjustment') return t.kind === 'video' || t.kind === 'text'
    const a = findAsset(useStore.getState().project, c.assetId)
    return a?.kind === 'audio' ? t.kind === 'audio' : t.kind === 'video'
  }

  const overlaps = (p: Project, c: Clip, ignore: string[] = []): boolean =>
    p.clips.some((o) => o.id !== c.id && !ignore.includes(o.id) && o.trackId === c.trackId && o.start < clipEnd(c) - 1e-3 && clipEnd(o) > c.start + 1e-3)

  const neighbour = (p: Project, c: Clip, side: 'l' | 'r'): Clip | undefined =>
    p.clips.find((o) => o.trackId === c.trackId && o.id !== c.id && (side === 'l' ? Math.abs(clipEnd(o) - c.start) < 0.02 : Math.abs(o.start - clipEnd(c)) < 0.02))

  const clipMenu = (c: Clip): MenuItem[] => {
    const st = useStore.getState()
    const p = st.project
    const a = findAsset(p, c.assetId)
    const isVideo = c.kind === 'media' && a?.kind === 'video'
    const items: MenuItem[] = [
      { label: 'Split at playhead', shortcut: 'S', action: splitAtPlayhead },
      { label: 'Copy', shortcut: '⌘C', action: () => copy() },
      { label: 'Cut', shortcut: '⌘X', action: () => copy(true) },
      { label: 'Paste', shortcut: '⌘V', action: paste, disabled: !st.clipboard.length },
      { label: 'Duplicate', shortcut: '⌘D', action: duplicateSelection },
      { label: 'Paste colour', sep: true, action: () => pasteAttributes('color'), disabled: !st.attrClipboard },
      { label: 'Paste position & size', action: () => pasteAttributes('transform'), disabled: !st.attrClipboard },
      { label: 'Paste effects & animation', action: () => pasteAttributes('effects'), disabled: !st.attrClipboard },
      { label: 'Paste audio settings', action: () => pasteAttributes('audio'), disabled: !st.attrClipboard },
      { label: 'Paste all attributes', shortcut: '⌥⌘V', action: () => pasteAttributes('all'), disabled: !st.attrClipboard }
    ]
    if (isVideo) {
      items.push(
        { label: c.linkId ? 'Unlink audio' : 'Detach audio', sep: true, action: c.linkId ? unlink : detachAudio, disabled: !a?.hasAudio && !c.linkId },
        { label: 'Freeze frame (2s)', action: () => freezeFrame(2) },
        { label: a?.derivedFrom?.kind === 'reverse' ? 'Un-reverse' : 'Reverse', action: () => void deriveClip('reverse') },
        { label: a?.derivedFrom?.kind === 'stabilize' ? 'Remove stabilisation' : 'Stabilise', action: () => void deriveClip('stabilize') },
        ...SPEED_RAMPS.map((r, i) => ({ label: `Speed ramp: ${r.label}`, sep: i === 0, action: () => speedRamp(r.id) }))
      )
    }
    if (prevClip(p, c)) items.push({ label: c.transition ? 'Remove transition' : 'Add crossfade', sep: true, action: () => setTransition(c.id, c.transition ? null : 'crossfade', 0.5) })
    items.push(
      { label: c.groupId ? 'Ungroup' : 'Group', shortcut: c.groupId ? '⇧⌘G' : '⌘G', sep: true, action: c.groupId ? ungroup : group, disabled: !c.groupId && st.selection.length < 2 },
      c.nested
        ? { label: 'Un-nest', action: () => unnestClip(c.id) }
        : { label: 'Nest into one clip', action: () => void nestSelection().catch((e: Error) => useStore.getState().notify(`Nest failed: ${e.message}`, 'error')), disabled: st.selection.length < 2 },
      { label: 'Delete', shortcut: '⌫', sep: true, danger: true, action: () => deleteSelection(false) },
      { label: 'Ripple delete', shortcut: '⇧⌫', danger: true, action: () => deleteSelection(true) }
    )
    return items
  }

  const onContextMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    const st = useStore.getState()
    const clipEl = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]')
    if (clipEl) {
      const id = clipEl.dataset.clip!
      if (!st.selection.includes(id)) st.select(expandSelection([id]))
      const c = st.project.clips.find((x) => x.id === id)!
      st.set({ contextMenu: { x: e.clientX, y: e.clientY, items: clipMenu(c) } })
      return
    }
    const t = timeAt(e.clientX)
    st.set({
      contextMenu: {
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: 'Paste here', disabled: !st.clipboard.length, action: () => { st.setPlayhead(t); paste() } },
          { label: 'Add marker here', action: () => { st.setPlayhead(t); addMarker() } },
          { label: 'Add video track', sep: true, action: () => addTrack('video') },
          { label: 'Add text track', action: () => addTrack('text') },
          { label: 'Add audio track', action: () => addTrack('audio') }
        ]
      }
    })
  }

  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    const st = useStore.getState()
    const markerEl = target.closest<HTMLElement>('[data-marker]')
    if (markerEl) {
      const m = (st.project.markers ?? []).find((x) => x.id === markerEl.dataset.marker)
      if (m) {
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        drag.current = { mode: 'marker', id: m.id, x0: e.clientX, t0: m.t }
        st.setPlayhead(m.t)
      }
      return
    }
    const clipEl = target.closest<HTMLElement>('[data-clip]')
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    if (!clipEl) {
      drag.current = { mode: 'scrub' }
      // Clicking empty track space clears the selection; the ruler only moves the playhead.
      if (!e.shiftKey && !target.closest('.ruler')) st.select([])
      st.setPlayhead(timeAt(e.clientX))
      return
    }
    const id = clipEl.dataset.clip!
    const clip = st.project.clips.find((c) => c.id === id)!
    const track = st.project.tracks.find((t) => t.id === clip.trackId)
    const solo = e.altKey
    if (st.tool === 'razor') {
      const t = snap(timeAt(e.clientX), [])
      setSnapLine(null)
      if (!track?.locked) st.commit((p) => splitAt(p, t, expandSelection([id], p)), { label: 'Cut' })
      return
    }
    if (e.shiftKey || e.metaKey) st.select(st.selection.includes(id) ? st.selection.filter((x) => x !== id) : [...st.selection, ...(solo ? [id] : expandSelection([id]))])
    else if (!st.selection.includes(id)) st.select(solo ? [id] : expandSelection([id]))
    if (track?.locked) return
    const handle = target.dataset.handle
    const p = st.project
    if (handle && st.tool === 'roll') {
      const other = neighbour(p, clip, handle as 'l' | 'r')
      if (other) {
        drag.current = handle === 'l' ? { mode: 'roll', x0: e.clientX, left: other, right: clip } : { mode: 'roll', x0: e.clientX, left: clip, right: other }
        return
      }
    }
    if (handle) {
      const rippleTrim = st.tool === 'ripple'
      drag.current = { mode: handle === 'l' ? 'trim-l' : 'trim-r', id, x0: e.clientX, orig: clip, ripple: rippleTrim, after: p.clips.filter((c) => c.trackId === clip.trackId && c.start >= clipEnd(clip) - 1e-3 && c.id !== clip.id) }
    } else if (st.tool === 'slip' && clip.kind === 'media') drag.current = { mode: 'slip', x0: e.clientX, orig: clip }
    else if (st.tool === 'slide') drag.current = { mode: 'slide', x0: e.clientX, orig: clip, prev: neighbour(p, clip, 'l'), next: neighbour(p, clip, 'r') }
    else {
      const ids = useStore.getState().selection
      drag.current = { mode: 'move', id, x0: e.clientX, y0: e.clientY, orig: clip, others: p.clips.filter((c) => ids.includes(c.id) && c.id !== id), solo }
    }
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    if (tool === 'razor' && scrollRef.current) setHoverX(timeAt(e.clientX) * zoom)
    const d = drag.current
    if (!d) return
    const st = useStore.getState()
    if (d.mode === 'scrub') {
      st.setPlayhead(timeAt(e.clientX))
      return
    }
    const dt = (e.clientX - d.x0) / zoom
    const p = st.project
    if (d.mode === 'marker') {
      const t = Math.max(0, d.t0 + dt)
      updateMarker(d.id, { t })
      st.setPlayhead(t)
      return
    }
    const minLen = 1 / 30
    const maxSrcOf = (c: Clip): number => {
      const a = findAsset(p, c.assetId)
      return a && a.kind !== 'image' && c.kind === 'media' && !c.freeze ? a.duration : Infinity
    }
    const put = (clips: Clip[], key: string): void => {
      const byId = new Map(clips.map((c) => [c.id, c]))
      st.commit((q) => ({ ...q, clips: q.clips.map((c) => byId.get(c.id) ?? c) }), { coalesce: key })
    }
    if (d.mode === 'move') {
      let start = Math.max(0, d.orig.start + dt)
      const len = clipDuration(d.orig)
      const s1 = snap(start, [d.orig.id, ...d.others.map((o) => o.id)])
      const s2 = snap(start + len, [d.orig.id, ...d.others.map((o) => o.id)]) - len
      start = Math.abs(s1 - start) <= Math.abs(s2 - start) ? s1 : s2
      let delta = start - d.orig.start
      // Never push any clip of the moving set before zero.
      const minStart = Math.min(d.orig.start, ...d.others.map((o) => o.start))
      if (minStart + delta < 0) delta = -minStart
      const row = d.others.length ? undefined : rowAt(e.clientY)
      const trackId = row && compatible(d.orig, row) && !row.locked ? row.id : d.orig.trackId
      const moving = [{ ...d.orig, start: d.orig.start + delta, trackId }, ...d.others.map((o) => ({ ...o, start: o.start + delta }))]
      const ids = moving.map((m) => m.id)
      // On the magnetic main track, clips can pass each other (they re-pack when you let go).
      const main = [...p.tracks].reverse().find((t) => t.kind === 'video')
      const free = moving.every((m) => (st.magnetic && m.trackId === main?.id) || !overlaps({ ...p, clips: [...p.clips.filter((c) => !ids.includes(c.id)), ...moving] }, m))
      if (!free) return
      put(moving, `drag:${d.orig.id}`)
    } else if (d.mode === 'trim-l') {
      const o = d.orig
      const generated = o.kind !== 'media' || findAsset(p, o.assetId)?.kind === 'image' || o.freeze
      let start = snap(Math.max(0, o.start + dt), [o.id])
      start = Math.min(start, clipEnd(o) - minLen)
      let next: Clip
      if (generated) next = { ...o, start, in: o.freeze ? o.in : 0, out: (o.freeze ? o.in : 0) + (clipEnd(o) - start) }
      else {
        let inPt = o.in + (start - o.start) * o.speed
        if (inPt < 0) {
          inPt = 0
          start = o.start - o.in / o.speed
        }
        next = { ...o, start, in: inPt }
      }
      if (next.keyframes) next.keyframes = Object.fromEntries(Object.entries(o.keyframes ?? {}).map(([k, ks]) => [k, (ks ?? []).map((x) => ({ ...x, t: x.t - (next.start - o.start) }))]))
      if (d.ripple) {
        // Ripple trim at the head: the clip keeps its start, everything after moves.
        const shift = next.start - o.start
        next = { ...next, start: o.start }
        put([next, ...d.after.map((c) => ({ ...c, start: c.start - shift }))], `trim:${o.id}`)
        return
      }
      if (!overlaps(p, next)) put([next], `trim:${o.id}`)
    } else if (d.mode === 'trim-r') {
      const o = d.orig
      const generated = o.kind !== 'media' || findAsset(p, o.assetId)?.kind === 'image' || o.freeze
      const end = snap(clipEnd(o) + dt, [o.id])
      const out = Math.min(maxSrcOf(o), Math.max(o.in + minLen * o.speed, o.in + (end - o.start) * o.speed))
      const next = generated ? { ...o, out: o.in + Math.max(minLen, end - o.start) } : { ...o, out }
      if (d.ripple) {
        const shift = clipEnd(next) - clipEnd(o)
        put([next, ...d.after.map((c) => ({ ...c, start: c.start + shift }))], `trim:${o.id}`)
        return
      }
      if (!overlaps(p, next)) put([next], `trim:${o.id}`)
    } else if (d.mode === 'roll') {
      const { left, right } = d
      const cut0 = clipEnd(left)
      let cut = snap(cut0 + dt, [left.id, right.id])
      // Bounds: both clips keep at least a frame and stay inside their sources.
      const lo = Math.max(left.start + minLen, cut0 - (right.in / right.speed), cut0 - (clipEnd(right) - right.start) + minLen)
      const hi = Math.min(clipEnd(right) - minLen, cut0 + (maxSrcOf(left) - left.out) / left.speed)
      cut = Math.max(lo, Math.min(hi, cut))
      const k = cut - cut0
      const L = { ...left, out: left.out + k * left.speed }
      const R = { ...right, start: right.start + k, in: right.in + k * right.speed }
      put([L, R], `roll:${left.id}`)
    } else if (d.mode === 'slip') {
      const o = d.orig
      const len = o.out - o.in
      const maxIn = maxSrcOf(o) - len
      const inPt = Math.max(0, Math.min(maxIn, o.in - dt * o.speed))
      put([{ ...o, in: inPt, out: inPt + len }], `slip:${o.id}`)
      // Show the frame being chosen.
      st.setPlayhead(o.start)
    } else if (d.mode === 'slide') {
      const { orig: o, prev, next } = d
      let k = dt
      if (prev) k = Math.max(k, -(clipDuration(prev) - minLen))
      if (prev) k = Math.min(k, prev.kind === 'media' ? (maxSrcOf(prev) - prev.out) / prev.speed : Infinity)
      if (next) k = Math.min(k, clipDuration(next) - minLen)
      if (next) k = Math.max(k, next.kind === 'media' ? -next.in / next.speed : -Infinity)
      if (!prev) k = Math.max(k, -o.start)
      const out: Clip[] = [{ ...o, start: o.start + k }]
      if (prev) out.push({ ...prev, out: prev.out + k * prev.speed })
      if (next) out.push({ ...next, start: next.start + k, in: next.in + k * next.speed })
      put(out, `slide:${o.id}`)
    }
  }

  const onPointerUp = (): void => {
    const d = drag.current
    drag.current = null
    setSnapLine(null)
    // Magnetic: re-pack the main track once a move finishes.
    if (d?.mode === 'move' && useStore.getState().magnetic) useStore.getState().commit((p) => ({ ...p }), { label: 'Move clip' })
  }

  // Drop media from the bin, or a transition onto a clip.
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    const st = useStore.getState()
    const tr = e.dataTransfer.getData('vanta/transition') as TransitionType
    if (tr) {
      const clipEl = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]')
      const c = clipEl && st.project.clips.find((x) => x.id === clipEl.dataset.clip)
      if (!c) return
      // Dropped near a clip's end: put it on the next clip instead.
      const t = timeAt(e.clientX)
      const next = st.project.clips.find((o) => o.trackId === c.trackId && Math.abs(o.start - clipEnd(c)) < 0.02)
      const target = next && t > c.start + clipDuration(c) / 2 ? next : c
      if (!prevClip(st.project, target)) return st.notify('Transitions go between two clips that touch on the same track.', 'error')
      setTransition(target.id, tr, 0.5)
      st.select([target.id])
      st.set({ inspectorTab: 'video' })
      return
    }
    const id = e.dataTransfer.getData('vanta/asset')
    const asset = st.project.assets.find((a) => a.id === id)
    if (!asset) return
    const row = rowAt(e.clientY)
    const t = snap(timeAt(e.clientX), [])
    setSnapLine(null)
    const okTrack = row && (asset.kind === 'audio' ? row.kind === 'audio' : row.kind === 'video') ? row.id : undefined
    st.commit((p) => addAssetToTimeline(p, asset, okTrack, t), { label: 'Add clip' })
  }

  // Keep the playhead visible while playing.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !useStore.getState().playing) return
    const x = playhead * zoom
    if (x > el.scrollLeft + el.clientWidth - 80) el.scrollLeft = x - 80
    if (x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 80)
  }, [playhead, zoom])

  const onWheel = (e: React.WheelEvent): void => {
    if (e.ctrlKey || e.metaKey) {
      const st = useStore.getState()
      const el = scrollRef.current!
      const t = timeAt(e.clientX)
      const z = st.zoom * Math.exp(-e.deltaY * 0.01)
      st.setZoom(z)
      requestAnimationFrame(() => {
        el.scrollLeft = t * useStore.getState().zoom - (e.clientX - el.getBoundingClientRect().left)
      })
    }
  }

  const fit = (): void => {
    const el = scrollRef.current
    if (el) useStore.getState().setZoom((el.clientWidth - 40) / Math.max(5, duration))
  }

  const toggleTrack = (id: string, key: 'muted' | 'hidden' | 'locked'): void =>
    useStore.getState().commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, [key]: !t[key] } : t)) }), { label: key === 'muted' ? 'Mute track' : key === 'hidden' ? 'Hide track' : 'Lock track' })

  const trackMenu = (e: React.MouseEvent, t: Track): void => {
    e.preventDefault()
    const i = project.tracks.findIndex((x) => x.id === t.id)
    useStore.getState().set({
      contextMenu: {
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: 'Rename', action: () => setRenaming(t.id) },
          { label: 'Move up', disabled: i === 0, action: () => moveTrack(t.id, -1) },
          { label: 'Move down', disabled: i === project.tracks.length - 1, action: () => moveTrack(t.id, 1) },
          { label: 'Add video track', sep: true, action: () => addTrack('video') },
          { label: 'Add text track', action: () => addTrack('text') },
          { label: 'Add audio track', action: () => addTrack('audio') },
          { label: 'Delete track', sep: true, danger: true, action: () => removeTrack(t.id) }
        ]
      }
    })
  }

  // Ruler ticks adapted to zoom.
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * zoom >= 70) ?? 600
  const ticks: number[] = []
  for (let t = 0; t * zoom < contentW; t += step) ticks.push(t)
  const main = [...project.tracks].reverse().find((t) => t.kind === 'video')

  return (
    <div className="timeline">
      <div className="timeline-toolbar">
        <div className="tool-group" role="radiogroup" aria-label="Edit tool">
          {TOOLS.map((t) => (
            <button key={t.id} className={`tool toggle ${tool === t.id ? 'on' : ''}`} title={`${t.label} (${t.key}) — ${t.tip}`} onClick={() => useStore.getState().set({ tool: t.id })}>
              <Icon name={`tool-${t.id}`} />
            </button>
          ))}
        </div>
        <div className="sep" />
        <button className="tool" title="Split at playhead (S)" onClick={splitAtPlayhead}><Icon name="split" /> Split</button>
        <button className="tool" title="Delete (⌫)" disabled={!selection.length} onClick={() => deleteSelection()}><Icon name="trash" /></button>
        <button className="tool" title="Add marker (M)" onClick={() => addMarker()}><Icon name="marker" /></button>
        <button className="tool" title="Freeze frame at playhead" onClick={() => freezeFrame(2)}><Icon name="freeze" /></button>
        <div className="sep" />
        <button className={`tool toggle ${ripple ? 'on' : ''}`} title="Ripple delete closes gaps" onClick={() => useStore.getState().set({ rippleDelete: !ripple })}>Ripple</button>
        <button className={`tool toggle ${magnetic ? 'on' : ''}`} title={`Magnetic main track: clips on “${main?.name ?? 'Main'}” always sit end to end`} onClick={() => {
          const st = useStore.getState()
          st.set({ magnetic: !magnetic })
          if (!magnetic) st.commit((p) => ({ ...p }), { label: 'Magnetic main track' })
        }}>Magnetic</button>
        <button className={`tool toggle ${snapping ? 'on' : ''}`} title="Snap to edges, markers, beats and the playhead" onClick={() => useStore.getState().set({ snapping: !snapping })}><Icon name="magnet" /> Snap</button>
        <div className="grow" />
        <span className="mono dim">{formatTime(playhead, project.settings.fps)} / {formatTime(duration, project.settings.fps)}</span>
        <div className="sep" />
        <button className="tool" title="Zoom to fit" onClick={fit}><Icon name="fit" /></button>
        <input className="zoom" type="range" min={Math.log(4)} max={Math.log(600)} step={0.01} value={Math.log(zoom)} onChange={(e) => useStore.getState().setZoom(Math.exp(Number(e.target.value)))} aria-label="Timeline zoom" />
      </div>
      <div className="timeline-body">
        <div className="track-headers" ref={headersRef} style={{ width: HEADER_W }}>
          <div className="ruler-corner" style={{ height: RULER_H }}>
            <button className="add-track" title="Add track" onClick={(e) => trackMenu(e, project.tracks[0])}>
              <Icon name="plus" size={13} /> Track
            </button>
          </div>
          {rows.map(({ track: t, h }) => (
            <div key={t.id} className={`track-header ${t.id === main?.id ? 'main' : ''}`} style={{ height: h, marginBottom: 4 }} onContextMenu={(e) => trackMenu(e, t)}>
              {renaming === t.id ? (
                <input
                  className="track-rename"
                  autoFocus
                  defaultValue={t.name}
                  onBlur={(e) => { renameTrack(t.id, e.target.value || t.name); setRenaming(null) }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur() }}
                />
              ) : (
                <span className="track-name" onDoubleClick={() => setRenaming(t.id)} title="Double-click to rename, right-click for more">{t.name}</span>
              )}
              <div className="track-buttons">
                {t.kind !== 'text' && <button className={t.muted ? 'off' : ''} title="Mute" onClick={() => toggleTrack(t.id, 'muted')}><Icon name={t.muted ? 'mute' : 'volume'} /></button>}
                {t.kind !== 'audio' && <button className={t.hidden ? 'off' : ''} title="Hide" onClick={() => toggleTrack(t.id, 'hidden')}><Icon name={t.hidden ? 'eyeOff' : 'eye'} /></button>}
                <button className={t.locked ? 'off' : ''} title="Lock" onClick={() => toggleTrack(t.id, 'locked')}><Icon name={t.locked ? 'lock' : 'unlock'} /></button>
              </div>
            </div>
          ))}
        </div>
        <div
          className={`timeline-scroll tool-${tool}`}
          ref={scrollRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => setHoverX(null)}
          onWheel={onWheel}
          onScroll={(e) => {
            if (headersRef.current) headersRef.current.scrollTop = (e.currentTarget as HTMLElement).scrollTop
          }}
          onContextMenu={onContextMenu}
          onDragOver={(e) => e.preventDefault()}
          onDrop={onDrop}
        >
          <div className="timeline-content" style={{ width: contentW }}>
            <div className="ruler" style={{ height: RULER_H }}>
              {ticks.map((t) => (
                <div key={t} className="tick" style={{ left: t * zoom }}>
                  <span>{t >= 60 ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : `${t}s`}</span>
                </div>
              ))}
              {(project.markers ?? []).map((m) => (
                <div
                  key={m.id}
                  className="marker"
                  data-marker={m.id}
                  style={{ left: m.t * zoom, ['--mk' as string]: m.color }}
                  title={`${m.label} · drag to move, double-click to rename, right-click to delete`}
                  onDoubleClick={() => {
                    const label = prompt('Marker name', m.label)
                    if (label !== null) updateMarker(m.id, { label })
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    useStore.getState().set({ contextMenu: { x: e.clientX, y: e.clientY, items: [
                      { label: 'Rename…', action: () => { const label = prompt('Marker name', m.label); if (label !== null) updateMarker(m.id, { label }) } },
                      ...['#ffd400', '#5ee6a8', '#5aa8ff', '#ff6b8a', '#c58cff'].map((color, i) => ({ label: `● ${['Yellow', 'Green', 'Blue', 'Pink', 'Purple'][i]}`, sep: i === 0, action: () => updateMarker(m.id, { color }) })),
                      { label: 'Delete marker', sep: true, danger: true, action: () => removeMarker(m.id) }
                    ] } })
                  }}
                >
                  <span>{m.label}</span>
                </div>
              ))}
            </div>
            {rows.map(({ track: t, h }) => (
              <div key={t.id} className={`track-row track-${t.kind} ${t.hidden ? 'hidden' : ''} ${t.locked ? 'locked' : ''}`} style={{ height: h, marginBottom: 4 }}>
                {project.clips
                  .filter((c) => c.trackId === t.id)
                  .map((c) => (
                    <ClipView key={c.id} clip={c} project={project} zoom={zoom} selected={selection.includes(c.id)} height={h} />
                  ))}
              </div>
            ))}
            {(project.markers ?? []).map((m) => <div key={m.id} className="marker-line" style={{ left: m.t * zoom, background: m.color }} />)}
            {snapLine !== null && <div className="snap-line" style={{ left: snapLine * zoom }} />}
            {tool === 'razor' && hoverX !== null && <div className="razor-line" style={{ left: hoverX }} />}
            <div className="playhead" style={{ left: playhead * zoom }}>
              <div className="playhead-knob" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export { TOOLS }
