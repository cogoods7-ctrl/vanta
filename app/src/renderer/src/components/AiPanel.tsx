// AI panel: one-click edits (Phase 3). The chat assistant, highlights and scene search build on these.
import { useState } from 'react'
import { useStore } from '../store'
import { DEFAULT_SILENCE, type SilenceSettings, reframeAll, removeFillers, removeSilences } from '../ai/tools'
import { Slider } from './Inspector'
import { Icon } from './Icon'

type Busy = null | 'silence' | 'fillers' | 'reframe'

export function AiPanel() {
  const hasClips = useStore((s) => s.project.clips.some((c) => c.kind === 'media'))
  const portrait = useStore((s) => s.project.settings.height > s.project.settings.width)
  const [busy, setBusy] = useState<Busy>(null)
  const [silence, setSilence] = useState<SilenceSettings>(DEFAULT_SILENCE)
  const [advanced, setAdvanced] = useState(false)

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(kind)
    try {
      await fn()
    } catch (e) {
      const msg = (e as Error).message
      if (msg !== 'Cancelled') useStore.getState().notify(msg, 'error')
    } finally {
      setBusy(null)
    }
  }
  const spin = (k: Busy, icon: string) => (busy === k ? <span className="spinner" /> : <Icon name={icon} />)

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>AI tools</h3>
      </div>
      {!hasClips && <p className="dim small" style={{ padding: '0 14px' }}>Add a video to the timeline to use these.</p>}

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

      <p className="model-note small">Chat editing and highlight finding are coming next.</p>
    </div>
  )
}
