import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type Asset, type Clip, type Project, type Track, clipDuration, clipEnd, findAsset, projectDuration } from '@shared/model'
import { snapPoints } from '@shared/timeline'
import { addAssetToTimeline, deleteSelection, formatTime, splitAtPlayhead } from '../actions'
import { useStore } from '../store'
import { Icon } from './Icon'

const ROW_H: Record<Track['kind'], number> = { video: 58, audio: 44, text: 30 }
const HEADER_W = 132
const RULER_H = 26

type Drag =
  | { mode: 'move'; id: string; x0: number; y0: number; orig: Clip; others: Clip[] }
  | { mode: 'trim-l' | 'trim-r'; id: string; x0: number; orig: Clip }
  | { mode: 'scrub' }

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
    const srcAt = (x: number): number => clip.in + (x / zoom) * clip.speed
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
    if (asset.waveform && asset.peaksPerSecond) {
      const pps = asset.peaksPerSecond
      const wf = asset.waveform
      const isAudio = asset.kind === 'audio'
      const hh = isAudio ? height : height * 0.35
      ctx.fillStyle = isAudio ? 'rgba(120, 214, 255, 0.85)' : 'rgba(255,255,255,0.55)'
      for (let x = 0; x < w; x++) {
        const a = Math.floor(srcAt(x) * pps)
        const b = Math.max(a + 1, Math.floor(srcAt(x + 1) * pps))
        let m = 0
        for (let i = a; i < b && i < wf.length; i++) if (wf[i] > m) m = wf[i]
        const v = Math.min(1, Math.sqrt(m)) * hh * clip.volume
        if (isAudio) ctx.fillRect(x, (height - v) / 2, 1, Math.max(1, v))
        else ctx.fillRect(x, height - v, 1, Math.max(1, v))
      }
    }
  })
  return <canvas ref={ref} className="clip-canvas" style={{ width, height }} />
})

function ClipView({ clip, project, zoom, selected, height }: { clip: Clip; project: Project; zoom: number; selected: boolean; height: number }) {
  const asset = findAsset(project, clip.assetId)
  const w = clipDuration(clip) * zoom
  const label = clip.kind === 'text' ? clip.text?.content : asset?.name
  const kind = clip.kind === 'text' ? 'text' : asset?.kind ?? 'video'
  return (
    <div
      className={`clip clip-${kind} ${selected ? 'selected' : ''}`}
      data-clip={clip.id}
      style={{ left: clip.start * zoom, width: Math.max(2, w), height }}
    >
      {clip.kind === 'media' && <ClipCanvas clip={clip} asset={asset} width={w} height={height - 2} zoom={zoom} />}
      <div className="clip-label">
        {clip.speed !== 1 && <span className="clip-badge">{clip.speed}×</span>}
        {clip.reframe && <span className="clip-badge">AUTO</span>}
        {label}
      </div>
      {clip.fadeIn > 0 && <div className="fade fade-in" style={{ width: clip.fadeIn * zoom }} />}
      {clip.fadeOut > 0 && <div className="fade fade-out" style={{ width: clip.fadeOut * zoom }} />}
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
  const scrollRef = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [snapLine, setSnapLine] = useState<number | null>(null)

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
    const pts = [...snapPoints(useStore.getState().project, exclude), useStore.getState().playhead]
    const tol = 8 / zoom
    let best = t
    let bd = tol
    for (const p of pts) {
      const d = Math.abs(p - t)
      if (d < bd) {
        bd = d
        best = p
      }
    }
    setSnapLine(best !== t ? best : null)
    return best
  }

  const compatible = (c: Clip, t: Track): boolean => {
    if (c.kind === 'text') return t.kind === 'text'
    const a = findAsset(useStore.getState().project, c.assetId)
    return a?.kind === 'audio' ? t.kind === 'audio' : t.kind === 'video'
  }

  const overlaps = (p: Project, c: Clip): boolean =>
    p.clips.some((o) => o.id !== c.id && o.trackId === c.trackId && o.start < clipEnd(c) - 1e-3 && clipEnd(o) > c.start + 1e-3)

  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    const clipEl = target.closest<HTMLElement>('[data-clip]')
    const st = useStore.getState()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    if (!clipEl) {
      drag.current = { mode: 'scrub' }
      if (!e.shiftKey) st.select([])
      st.setPlayhead(timeAt(e.clientX))
      return
    }
    const id = clipEl.dataset.clip!
    const clip = st.project.clips.find((c) => c.id === id)!
    const track = st.project.tracks.find((t) => t.id === clip.trackId)
    if (e.shiftKey || e.metaKey) st.select(st.selection.includes(id) ? st.selection.filter((x) => x !== id) : [...st.selection, id])
    else if (!st.selection.includes(id)) st.select([id])
    if (track?.locked) return
    const handle = target.dataset.handle
    if (handle) drag.current = { mode: handle === 'l' ? 'trim-l' : 'trim-r', id, x0: e.clientX, orig: clip }
    else {
      const ids = useStore.getState().selection
      drag.current = { mode: 'move', id, x0: e.clientX, y0: e.clientY, orig: clip, others: st.project.clips.filter((c) => ids.includes(c.id) && c.id !== id) }
    }
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const st = useStore.getState()
    if (d.mode === 'scrub') {
      st.setPlayhead(timeAt(e.clientX))
      return
    }
    const dt = (e.clientX - d.x0) / zoom
    const p = st.project
    const asset = findAsset(p, d.orig.assetId)
    const maxSrc = asset && asset.kind !== 'image' ? asset.duration : Infinity
    if (d.mode === 'move') {
      let start = Math.max(0, d.orig.start + dt)
      const len = clipDuration(d.orig)
      const s1 = snap(start, [d.id])
      const s2 = snap(start + len, [d.id]) - len
      start = Math.abs(s1 - start) <= Math.abs(s2 - start) ? s1 : s2
      const delta = start - d.orig.start
      const row = d.others.length ? undefined : rowAt(e.clientY)
      const trackId = row && compatible(d.orig, row) && !row.locked ? row.id : d.orig.trackId
      const moved = { ...d.orig, start, trackId }
      if (overlaps(p, moved)) return
      st.commit(
        (q) => ({
          ...q,
          clips: q.clips.map((c) => {
            if (c.id === d.id) return moved
            const o = d.others.find((x) => x.id === c.id)
            return o ? { ...o, start: Math.max(0, o.start + delta) } : c
          })
        }),
        { coalesce: `drag:${d.id}` }
      )
    } else if (d.mode === 'trim-l') {
      const o = d.orig
      const minLen = 1 / 30
      let start = snap(Math.max(0, o.start + dt), [d.id])
      let inPt = o.in + (start - o.start) * o.speed
      if (o.kind === 'text' || asset?.kind === 'image') {
        start = Math.min(start, clipEnd(o) - minLen)
        const next = { ...o, start, in: 0, out: clipEnd(o) - start }
        if (!overlaps(p, next)) st.commit((q) => ({ ...q, clips: q.clips.map((c) => (c.id === o.id ? next : c)) }), { coalesce: `trim:${o.id}` })
        return
      }
      if (inPt < 0) {
        inPt = 0
        start = o.start - o.in / o.speed
      }
      if (inPt > o.out - minLen) return
      const next = { ...o, start, in: inPt }
      if (!overlaps(p, next)) st.commit((q) => ({ ...q, clips: q.clips.map((c) => (c.id === o.id ? next : c)) }), { coalesce: `trim:${o.id}` })
    } else {
      const o = d.orig
      const end = snap(clipEnd(o) + dt, [d.id])
      const out = Math.min(maxSrc, Math.max(o.in + 1 / 30, o.in + (end - o.start) * o.speed))
      const next = { ...o, out }
      if (!overlaps(p, next)) st.commit((q) => ({ ...q, clips: q.clips.map((c) => (c.id === o.id ? next : c)) }), { coalesce: `trim:${o.id}` })
    }
  }

  const onPointerUp = (): void => {
    drag.current = null
    setSnapLine(null)
  }

  // Drop media from the bin.
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    const id = e.dataTransfer.getData('vanta/asset')
    const st = useStore.getState()
    const asset = st.project.assets.find((a) => a.id === id)
    if (!asset) return
    const row = rowAt(e.clientY)
    const t = snap(timeAt(e.clientX), [])
    setSnapLine(null)
    const okTrack = row && (asset.kind === 'audio' ? row.kind === 'audio' : row.kind === 'video') ? row.id : undefined
    st.commit((p) => addAssetToTimeline(p, asset, okTrack, t))
  }

  // Keep the playhead visible while playing.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !useStore.getState().playing) return
    const x = playhead * zoom
    if (x > el.scrollLeft + el.clientWidth - 80) el.scrollLeft = x - 80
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
    useStore.getState().commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, [key]: !t[key] } : t)) }))

  // Ruler ticks adapted to zoom.
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * zoom >= 70) ?? 600
  const ticks: number[] = []
  for (let t = 0; t * zoom < contentW; t += step) ticks.push(t)

  return (
    <div className="timeline">
      <div className="timeline-toolbar">
        <button className="tool" title="Split at playhead (S)" onClick={splitAtPlayhead}><Icon name="split" /> Split</button>
        <button className="tool" title="Delete (⌫)" disabled={!selection.length} onClick={() => deleteSelection()}><Icon name="trash" /> Delete</button>
        <div className="sep" />
        <button className={`tool toggle ${ripple ? 'on' : ''}`} title="Ripple delete closes gaps" onClick={() => useStore.getState().set({ rippleDelete: !ripple })}>Ripple</button>
        <button className={`tool toggle ${snapping ? 'on' : ''}`} title="Snap to edges and playhead" onClick={() => useStore.getState().set({ snapping: !snapping })}><Icon name="magnet" /> Snap</button>
        <div className="grow" />
        <span className="mono dim">{formatTime(playhead, project.settings.fps)} / {formatTime(duration, project.settings.fps)}</span>
        <div className="sep" />
        <button className="tool" title="Zoom to fit" onClick={fit}><Icon name="fit" /></button>
        <input className="zoom" type="range" min={Math.log(4)} max={Math.log(600)} step={0.01} value={Math.log(zoom)} onChange={(e) => useStore.getState().setZoom(Math.exp(Number(e.target.value)))} />
      </div>
      <div className="timeline-body">
        <div className="track-headers" style={{ width: HEADER_W }}>
          <div style={{ height: RULER_H }} />
          {rows.map(({ track: t, h }) => (
            <div key={t.id} className="track-header" style={{ height: h, marginBottom: 4 }}>
              <span className="track-name">{t.name}</span>
              <div className="track-buttons">
                {t.kind !== 'text' && <button className={t.muted ? 'off' : ''} title="Mute" onClick={() => toggleTrack(t.id, 'muted')}><Icon name={t.muted ? 'mute' : 'volume'} /></button>}
                {t.kind !== 'audio' && <button className={t.hidden ? 'off' : ''} title="Hide" onClick={() => toggleTrack(t.id, 'hidden')}><Icon name={t.hidden ? 'eyeOff' : 'eye'} /></button>}
                <button className={t.locked ? 'off' : ''} title="Lock" onClick={() => toggleTrack(t.id, 'locked')}><Icon name={t.locked ? 'lock' : 'unlock'} /></button>
              </div>
            </div>
          ))}
        </div>
        <div
          className="timeline-scroll"
          ref={scrollRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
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
            </div>
            {rows.map(({ track: t, h }) => (
              <div key={t.id} className={`track-row track-${t.kind} ${t.hidden ? 'hidden' : ''}`} style={{ height: h, marginBottom: 4 }}>
                {project.clips
                  .filter((c) => c.trackId === t.id)
                  .map((c) => (
                    <ClipView key={c.id} clip={c} project={project} zoom={zoom} selected={selection.includes(c.id)} height={h} />
                  ))}
              </div>
            ))}
            {snapLine !== null && <div className="snap-line" style={{ left: snapLine * zoom }} />}
            <div className="playhead" style={{ left: playhead * zoom }}>
              <div className="playhead-knob" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
