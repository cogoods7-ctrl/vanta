// One-click AI edits. These are also the "async actions" the chat assistant can trigger.
import { type Asset, findAsset } from '@shared/model'
import { removeRanges, silenceRanges, timelineWords, wordCutRanges } from '@shared/timeline'
import { useStore } from '../store'
import { autoReframe } from './reframe'
import { transcribeProject } from './transcribe'

const S = useStore.getState

export interface SilenceSettings {
  /** Anything quieter than this (dBFS) counts as silence. */
  noiseDb: number
  /** Only remove pauses longer than this. */
  minDuration: number
  /** Keep this much breathing room on each side of speech. */
  padding: number
}
export const DEFAULT_SILENCE: SilenceSettings = { noiseDb: -35, minDuration: 0.45, padding: 0.12 }

/** Map source-time silences of each audible clip to timeline ranges, padded, then ripple-cut them. */
export async function removeSilences(opts: SilenceSettings = DEFAULT_SILENCE): Promise<number> {
  const p = S().project
  const muted = new Set(p.tracks.filter((t) => t.muted || t.kind === 'audio').map((t) => t.id))
  const clips = p.clips.filter((c) => c.kind === 'media' && !c.muted && !muted.has(c.trackId))
  const byAsset = new Map<string, Asset>()
  for (const c of clips) {
    const a = findAsset(p, c.assetId)
    if (a?.hasAudio && a.kind !== 'image') byAsset.set(a.id, a)
  }
  if (!byAsset.size) {
    S().notify('No clips with audio on the timeline', 'error')
    return 0
  }
  const silences = new Map<string, [number, number][]>()
  for (const a of byAsset.values()) silences.set(a.id, await window.vanta.detectSilence(a, { noiseDb: opts.noiseDb, minDuration: opts.minDuration }))
  // Use the project as it is *now* (the user may have kept editing while ffmpeg ran).
  const merged = silenceRanges(S().project, silences, opts)
  const removed = merged.reduce((s, [a, b]) => s + b - a, 0)
  if (!merged.length) {
    S().notify('No long pauses found')
    return 0
  }
  S().commit((q) => removeRanges(q, merged))
  S().notify(`Removed ${merged.length} pauses · ${removed.toFixed(1)}s shorter`)
  return removed
}

export async function removeFillers(): Promise<number> {
  if (!S().project.assets.some((a) => a.transcript)) await transcribeProject()
  const words = timelineWords(S().project)
  const fillers = words.filter((w) => w.filler)
  if (!fillers.length) {
    S().notify('No filler words found')
    return 0
  }
  S().commit((p) => removeRanges(p, wordCutRanges(fillers, words)))
  S().notify(`Removed ${fillers.length} filler word${fillers.length > 1 ? 's' : ''}`)
  return fillers.length
}

/** Track faces in every wide video on the timeline and turn on follow-cropping. */
export async function reframeAll(): Promise<void> {
  const p = S().project
  const ratio = p.settings.width / p.settings.height
  const wide = p.assets.filter((a) => a.kind === 'video' && a.width / a.height > ratio + 0.05 && p.clips.some((c) => c.assetId === a.id))
  if (!wide.length) {
    S().notify('Nothing to reframe — clips already fit this format')
    return
  }
  for (const a of wide) {
    if (a.faceTrack) continue
    try {
      await autoReframe(a)
    } catch {
      // Tracking unavailable (e.g. no WebGL): still crop to the new format, centred.
    }
  }
  const ids = new Set(wide.map((a) => a.id))
  S().commit((q) => ({ ...q, clips: q.clips.map((c) => (c.assetId && ids.has(c.assetId) ? { ...c, reframe: true, fit: 'fill' } : c)) }))
}
