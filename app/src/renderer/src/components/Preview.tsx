import { useEffect, useRef, useState } from 'react'
import { type Clip, projectDuration } from '@shared/model'
import { visibleRect } from '@shared/anim'
import { formatTime } from '../actions'
import { useStore } from '../store'
import { setProp, valueAt } from '../editing'
import { Icon } from './Icon'
import { Welcome } from './Overlays'
import { PreviewEngine } from '../engine/preview'

export let previewEngine: PreviewEngine | null = null
/** J/K/L shuttle speed used the next time playback starts. */
export const shuttle = { rate: 1 }

type HandleDrag =
  | { mode: 'move'; id: string; x0: number; y0: number; vx: number; vy: number }
  | { mode: 'scale'; id: string; cx: number; cy: number; d0: number; s0: number }
  | { mode: 'rotate'; id: string; cx: number; cy: number; a0: number; r0: number }

/** Move / scale / rotate box for the selected clip, drawn over the canvas. */
function Handles({ canvas, k }: { canvas: HTMLCanvasElement | null; k: number }) {
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  useStore((s) => s.playhead)
  const drag = useRef<HandleDrag | null>(null)
  const playing = useStore((s) => s.playing)
  if (!canvas || selection.length !== 1 || playing || !previewEngine) return null
  const clip = project.clips.find((c) => c.id === selection[0])
  if (!clip) return null
  const track = project.tracks.find((t) => t.id === clip.trackId)
  if (track?.locked || track?.hidden) return null
  const st = previewEngine.layerOf(clip)
  if (!st) return null
  const r = visibleRect(st)
  const ox = canvas.offsetLeft
  const oy = canvas.offsetTop
  const box = { left: ox + r.x * k, top: oy + r.y * k, width: r.w * k, height: r.h * k }
  const cx = box.left + box.width / 2
  const cy = box.top + box.height / 2
  const { width: W, height: H } = project.settings

  const local = (e: React.PointerEvent): { x: number; y: number } => {
    const b = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
    return { x: e.clientX - b.left, y: e.clientY - b.top }
  }
  const down = (mode: HandleDrag['mode']) => (e: React.PointerEvent): void => {
    e.stopPropagation()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const p = local(e)
    const c = useStore.getState().project.clips.find((x) => x.id === clip.id) as Clip
    if (mode === 'move') drag.current = { mode, id: clip.id, x0: p.x, y0: p.y, vx: valueAt(c, 'x'), vy: valueAt(c, 'y') }
    else if (mode === 'scale') drag.current = { mode, id: clip.id, cx, cy, d0: Math.max(4, Math.hypot(p.x - cx, p.y - cy)), s0: valueAt(c, 'scale') }
    else drag.current = { mode, id: clip.id, cx, cy, a0: Math.atan2(p.y - cy, p.x - cx), r0: valueAt(c, 'rotation') }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const p = local(e)
    if (d.mode === 'move') {
      let x = d.vx + (p.x - d.x0) / k / W
      let y = d.vy + (p.y - d.y0) / k / H
      // Snap to the centre lines.
      if (Math.abs(x) < 0.012) x = 0
      if (Math.abs(y) < 0.012) y = 0
      setProp(d.id, 'x', x, 'canvas-move')
      setProp(d.id, 'y', y, 'canvas-move')
    } else if (d.mode === 'scale') {
      const s = Math.max(0.05, Math.min(6, (d.s0 * Math.hypot(p.x - d.cx, p.y - d.cy)) / d.d0))
      setProp(d.id, 'scale', Math.round(s * 1000) / 1000, 'canvas-scale')
    } else {
      let a = d.r0 + ((Math.atan2(p.y - d.cy, p.x - d.cx) - d.a0) * 180) / Math.PI
      a = ((a + 540) % 360) - 180
      if (e.shiftKey) a = Math.round(a / 15) * 15
      else if (Math.abs(a) < 2) a = 0
      setProp(d.id, 'rotation', Math.round(a * 10) / 10, 'canvas-rot')
    }
  }
  const up = (): void => {
    drag.current = null
  }
  return (
    <div className="handles" style={{ ...box, transform: `rotate(${st.rotation}deg)` }} onPointerDown={down('move')} onPointerMove={move} onPointerUp={up}>
      {(['nw', 'ne', 'sw', 'se'] as const).map((h) => (
        <div key={h} className={`handle-dot h-${h}`} onPointerDown={down('scale')} onPointerMove={move} onPointerUp={up} />
      ))}
      <div className="handle-rot" onPointerDown={down('rotate')} onPointerMove={move} onPointerUp={up} title="Rotate (⇧ for 15° steps)" />
    </div>
  )
}

/** Instagram/TikTok UI areas that cover the video. */
function SafeZones({ canvas, k }: { canvas: HTMLCanvasElement | null; k: number }) {
  const on = useStore((s) => s.safeZones)
  const { width: W, height: H } = useStore((s) => s.project.settings)
  if (!on || !canvas) return null
  const vertical = H > W * 1.4
  const style = { left: canvas.offsetLeft, top: canvas.offsetTop, width: W * k, height: H * k }
  return (
    <div className="safe-zones" style={style}>
      {vertical ? (
        <>
          <div className="sz sz-top" style={{ height: `${(220 / 1920) * 100}%` }}><span>Profile & caption bar</span></div>
          <div className="sz sz-bottom" style={{ height: `${(480 / 1920) * 100}%` }}><span>Caption, audio, buttons</span></div>
          <div className="sz sz-right" style={{ width: `${(150 / 1080) * 100}%`, top: '45%', bottom: `${(480 / 1920) * 100}%` }}><span>Likes</span></div>
        </>
      ) : (
        <div className="sz-frame" style={{ inset: '5%' }}><span>Title safe</span></div>
      )}
      <div className="sz-centre-v" />
      <div className="sz-centre-h" />
    </div>
  )
}

export function Preview() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<() => void>(() => undefined)
  const project = useStore((s) => s.project)
  const playing = useStore((s) => s.playing)
  const playhead = useStore((s) => s.playhead)
  const safeZones = useStore((s) => s.safeZones)
  const eyedropper = useStore((s) => s.eyedropper)
  const [k, setK] = useState(1)
  const [full, setFull] = useState(false)
  const { width, height, fps } = project.settings

  useEffect(() => {
    const engine = new PreviewEngine(canvasRef.current!)
    previewEngine = engine
    engine.setProject(useStore.getState().project)
    engine.seek(useStore.getState().playhead)
    engine.onTime = (t) => useStore.setState({ playhead: t })
    engine.onEnded = () => useStore.getState().setPlaying(false)
    // Fit the canvas (project aspect) inside the stage with a margin.
    const fit = (): void => {
      const stage = wrapRef.current!
      const { width: pw, height: ph } = useStore.getState().project.settings
      const m = document.fullscreenElement ? 0 : 32
      const sw = stage.clientWidth - m
      const sh = stage.clientHeight - m
      const kk = Math.max(0.01, Math.min(sw / pw, sh / ph))
      const cv = canvasRef.current!
      cv.style.width = `${Math.floor(pw * kk)}px`
      cv.style.height = `${Math.floor(ph * kk)}px`
      setK(Math.floor(pw * kk) / pw)
      engine.resize()
    }
    fitRef.current = fit
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(wrapRef.current!)
    const off = window.vanta.onAssetUpdate((id, patch) => {
      if (patch.proxyStatus === 'ready') engine.invalidateAsset(id)
    })
    const onFs = (): void => {
      setFull(!!document.fullscreenElement)
      requestAnimationFrame(fit)
    }
    document.addEventListener('fullscreenchange', onFs)
    void document.fonts.ready.then(() => engine.redraw())
    return () => {
      off()
      ro.disconnect()
      document.removeEventListener('fullscreenchange', onFs)
      engine.destroy()
      previewEngine = null
    }
  }, [])

  useEffect(() => {
    previewEngine?.setProject(project)
    fitRef.current()
  }, [project])
  useEffect(() => {
    if (playing) previewEngine?.play(shuttle.rate)
    else {
      shuttle.rate = 1
      previewEngine?.pause()
    }
  }, [playing])
  // External seeks (timeline scrub, AI ops). While playing the engine drives the playhead itself.
  useEffect(() => {
    if (!useStore.getState().playing) previewEngine?.seek(playhead)
  }, [playhead])

  const duration = projectDuration(project)
  const step = (d: number): void => {
    const st = useStore.getState()
    st.setPlaying(false)
    st.setPlayhead(st.playhead + d)
    previewEngine?.seek(useStore.getState().playhead)
  }

  const onStageDown = (e: React.PointerEvent): void => {
    const st = useStore.getState()
    const cv = canvasRef.current
    if (!cv) return
    const b = cv.getBoundingClientRect()
    const px = (e.clientX - b.left) / k
    const py = (e.clientY - b.top) / k
    if (st.eyedropper) {
      if (px < 0 || py < 0 || px > width || py > height) return
      const color = previewEngine?.pick(px, py)
      const id = st.eyedropper
      if (color) st.updateClip(id, (c) => ({ chroma: { ...(c.chroma ?? { similarity: 0.3, blend: 0.1, color }), color } }), 'chroma-pick')
      st.set({ eyedropper: null })
      return
    }
    // Click on the picture: select the top-most clip under the pointer.
    if (!previewEngine || st.playing) return
    const layers = [...st.project.clips]
      .filter((c) => c.kind !== 'adjustment' && !st.project.tracks.find((t) => t.id === c.trackId)?.hidden)
      .sort((a, b) => st.project.tracks.findIndex((t) => t.id === a.trackId) - st.project.tracks.findIndex((t) => t.id === b.trackId))
    for (const c of layers) {
      const ls = previewEngine.layerOf(c)
      if (!ls) continue
      const r = visibleRect(ls)
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
        if (!st.selection.includes(c.id)) st.select([c.id])
        return
      }
    }
    st.select([])
  }

  const toggleFull = (): void => {
    const el = wrapRef.current?.parentElement
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else void el.requestFullscreen()
  }

  useEffect(() => {
    const off = window.vanta.onMenu((cmd) => {
      if (cmd === 'fullscreenPreview') toggleFull()
    })
    return off
  }, [])

  return (
    <div className={`preview ${full ? 'fullscreen' : ''}`}>
      <div className={`preview-stage ${eyedropper ? 'picking' : ''}`} ref={wrapRef} onPointerDown={onStageDown}>
        <canvas ref={canvasRef} className="preview-canvas" />
        {!full && <Handles canvas={canvasRef.current} k={k} />}
        <SafeZones canvas={canvasRef.current} k={k} />
        {eyedropper && <div className="picking-hint">Click the background colour to remove</div>}
        {project.clips.length === 0 && project.assets.length === 0 && <Welcome />}
        {project.clips.length === 0 && project.assets.length > 0 && (
          <div className="preview-empty">
            <div className="mono dim">TIMELINE IS EMPTY</div>
            <div>Drag media from the left onto the timeline</div>
          </div>
        )}
      </div>
      <div className="transport">
        <span className="mono dim small">{width}×{height}</span>
        <button className={`icon-btn ${safeZones ? 'on' : ''}`} title="Safe zones (⌘⇧G)" onClick={() => useStore.getState().set({ safeZones: !safeZones })}><Icon name="safe" /></button>
        <div className="grow" />
        <button className="icon-btn" title="Back 1 frame (←)" onClick={() => step(-1 / fps)}><Icon name="back" /></button>
        <button className="play-btn" title="Play / pause (Space)" disabled={!duration} onClick={() => useStore.getState().setPlaying(!playing)}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <button className="icon-btn" title="Forward 1 frame (→)" onClick={() => step(1 / fps)}><Icon name="fwd" /></button>
        <div className="grow" />
        <span className="mono timecode">{formatTime(playhead, fps)}</span>
        <button className="icon-btn" title="Full-screen preview (⌘⇧F)" onClick={toggleFull}><Icon name="fullscreen" /></button>
      </div>
    </div>
  )
}
