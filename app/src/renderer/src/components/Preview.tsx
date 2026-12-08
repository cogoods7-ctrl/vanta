import { useEffect, useRef } from 'react'
import { projectDuration } from '@shared/model'
import { formatTime } from '../actions'
import { useStore } from '../store'
import { Icon } from './Icon'
import { PreviewEngine } from '../engine/preview'

export let previewEngine: PreviewEngine | null = null

export function Preview() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<() => void>(() => undefined)
  const project = useStore((s) => s.project)
  const playing = useStore((s) => s.playing)
  const playhead = useStore((s) => s.playhead)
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
      const sw = stage.clientWidth - 32
      const sh = stage.clientHeight - 32
      const k = Math.max(0.01, Math.min(sw / pw, sh / ph))
      const cv = canvasRef.current!
      cv.style.width = `${Math.floor(pw * k)}px`
      cv.style.height = `${Math.floor(ph * k)}px`
      engine.resize()
    }
    fitRef.current = fit
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(wrapRef.current!)
    const off = window.vanta.onAssetUpdate((id, patch) => {
      if (patch.proxyStatus === 'ready') engine.invalidateAsset(id)
    })
    return () => {
      off()
      ro.disconnect()
      engine.destroy()
      previewEngine = null
    }
  }, [])

  useEffect(() => {
    previewEngine?.setProject(project)
    fitRef.current()
  }, [project])
  useEffect(() => {
    if (playing) previewEngine?.play()
    else previewEngine?.pause()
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

  return (
    <div className="preview">
      <div className="preview-stage" ref={wrapRef}>
        <canvas ref={canvasRef} className="preview-canvas" />
        {project.clips.length === 0 && (
          <div className="preview-empty">
            <div className="mono dim">NO CLIPS YET</div>
            <div>Import a video to start editing</div>
          </div>
        )}
      </div>
      <div className="transport">
        <span className="mono dim small">{width}×{height}</span>
        <div className="grow" />
        <button className="icon-btn" title="Back 1 frame (←)" onClick={() => step(-1 / fps)}><Icon name="back" /></button>
        <button className="play-btn" title="Play / pause (Space)" disabled={!duration} onClick={() => useStore.getState().setPlaying(!playing)}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <button className="icon-btn" title="Forward 1 frame (→)" onClick={() => step(1 / fps)}><Icon name="fwd" /></button>
        <div className="grow" />
        <span className="mono timecode">{formatTime(playhead, fps)}</span>
      </div>
    </div>
  )
}
