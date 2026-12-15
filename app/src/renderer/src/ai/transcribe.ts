// Transcription: feeds audio to Whisper in windows (so an hour-long video never sits in memory as one
// buffer), cut at quiet moments so words aren't split, and stitches word timestamps back together.
import type { Asset, Project, Transcript, Word } from '@shared/model'
import { markFillers } from '@shared/timeline'
import { callWorker } from './client'
import { WHISPER_MODEL } from './models'
import { runLocalJob } from '../localJobs'
import { useStore } from '../store'

const WINDOW = 90 // seconds per window

/** Pick a cut point near `target` where the waveform is quietest. */
export function quietPoint(asset: Asset, target: number, search = 6): number {
  const wf = asset.waveform
  const pps = asset.peaksPerSecond ?? 50
  if (!wf?.length) return target
  let best = target
  let bestV = Infinity
  const a = Math.max(0, Math.floor((target - search) * pps))
  const b = Math.min(wf.length - 1, Math.floor(target * pps))
  for (let i = a; i <= b; i++) {
    // average over 0.2s to avoid picking a single zero-crossing inside a word
    let s = 0
    for (let j = i - 5; j <= i + 5; j++) s += wf[Math.max(0, Math.min(wf.length - 1, j))]
    if (s < bestV) {
      bestV = s
      best = i / pps
    }
  }
  return best
}

/**
 * Whisper tends to drop "um"/"uh". Find voiced gaps between words (sound present, no word) of
 * typical hesitation length and insert them as filler words so they can be removed.
 */
export function detectHesitations(words: Word[], asset: Asset): Word[] {
  const wf = asset.waveform
  const pps = asset.peaksPerSecond ?? 50
  if (!wf?.length || words.length < 2) return words
  const sorted = [...wf].sort((x, y) => x - y)
  const noise = sorted[Math.floor(sorted.length * 0.15)] ?? 0
  const voiced = Math.max(0.04, noise * 3)
  const out: Word[] = []
  for (let i = 0; i < words.length; i++) {
    out.push(words[i])
    const next = words[i + 1]
    if (!next) break
    const gapA = words[i].end + 0.05
    const gapB = next.start - 0.05
    if (gapB - gapA < 0.25) continue
    // find a continuous voiced run inside the gap
    let runStart = -1
    for (let k = Math.floor(gapA * pps); k <= Math.floor(gapB * pps); k++) {
      const loud = (wf[k] ?? 0) > voiced
      if (loud && runStart < 0) runStart = k
      if ((!loud || k === Math.floor(gapB * pps)) && runStart >= 0) {
        const s = runStart / pps
        const e = k / pps
        if (e - s >= 0.18 && e - s <= 1.2) out.push({ start: s, end: e, text: 'um', filler: true })
        runStart = -1
      }
    }
  }
  return out
}

export async function transcribeAsset(asset: Asset, language?: string, translate = false): Promise<Transcript> {
  const verb = translate ? 'Translating' : 'Transcribing'
  return runLocalJob('transcribe', `${verb} · ${asset.name}`, async ({ signal, progress }) => {
    const words: Word[] = []
    let start = 0
    while (start < asset.duration - 0.2) {
      if (signal.aborted) throw new Error('Cancelled')
      let end = Math.min(asset.duration, start + WINDOW)
      if (end < asset.duration - 5) end = quietPoint(asset, end)
      if (end - start < 5) end = Math.min(asset.duration, start + WINDOW)
      const audio = await window.vanta.pcm(asset.path, start, end - start)
      const offset = start
      const chunk = await callWorker<{ text: string; start: number; end: number }[]>(
        { type: 'transcribe', audio, language, translate },
        (p) => progress(Math.min(0.99, p * 0.3), `Downloading speech model (${WHISPER_MODEL.sizeMB} MB, first time only)…`),
        [audio.buffer]
      )
      for (const w of chunk) {
        if (!w.text) continue
        const s = offset + w.start
        const e = offset + Math.max(w.end, w.start + 0.05)
        // Drop duplicates from window overlap.
        const prev = words[words.length - 1]
        if (prev && s < prev.end - 0.05 && w.text === prev.text) continue
        words.push({ start: s, end: Math.min(e, asset.duration), text: w.text })
      }
      start = end
      progress(Math.min(0.99, start / asset.duration), `${verb}… ${Math.round((start / asset.duration) * 100)}%`)
    }
    if (translate) return { language: 'en', model: WHISPER_MODEL.repo, words: markFillers(words) }
    const withHesitations = detectHesitations(words, asset)
    return { language: language ?? 'auto', model: WHISPER_MODEL.repo, words: markFillers(withHesitations) }
  })
}

/**
 * Assets that may contain speech: anything on a video track, and voiceovers on audio tracks.
 * Music is skipped — Whisper invents words ("Thanks for watching!") over songs.
 */
export function spokenAssets(p: Project): Set<string | undefined> {
  const audioTracks = new Set(p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id))
  const out = new Set<string | undefined>()
  for (const c of p.clips) {
    if (c.kind !== 'media') continue
    const a = p.assets.find((x) => x.id === c.assetId)
    if (!a) continue
    if (!audioTracks.has(c.trackId) || /^voiceover/i.test(a.name)) out.add(a.id)
  }
  return out
}

/** Transcribe every asset used on the timeline that has audio and no transcript yet. */
export async function transcribeProject(language?: string): Promise<void> {
  const st = useStore.getState
  const used = spokenAssets(st().project)
  const todo = st().project.assets.filter((a) => used.has(a.id) && a.hasAudio && a.kind !== 'image' && !a.transcript)
  if (!todo.length) {
    st().notify('Everything on the timeline is already transcribed')
    return
  }
  for (const a of todo) {
    // Waveform powers quiet-point splitting and hesitation detection; wait briefly for it.
    for (let i = 0; i < 40 && !st().project.assets.find((x) => x.id === a.id)?.waveform; i++) await new Promise((r) => setTimeout(r, 250))
    const fresh = st().project.assets.find((x) => x.id === a.id) ?? a
    const transcript = await transcribeAsset(fresh, language)
    st().commit((p) => ({ ...p, assets: p.assets.map((x) => (x.id === a.id ? { ...x, transcript } : x)) }))
  }
  st().notify('Transcription complete')
}

/** English translation of every asset on the timeline (Whisper's translate task), for captions. */
export async function translateProject(language?: string): Promise<void> {
  const st = useStore.getState
  const used = spokenAssets(st().project)
  const todo = st().project.assets.filter((a) => used.has(a.id) && a.hasAudio && a.kind !== 'image' && !a.translation)
  for (const a of todo) {
    const translation = await transcribeAsset(a, language, true)
    st().commit((p) => ({ ...p, assets: p.assets.map((x) => (x.id === a.id ? { ...x, translation } : x)) }))
  }
  st().commit((p) => ({ ...p, captions: { ...p.captions, enabled: true, useTranslation: true } }), { label: 'English captions' })
  st().notify(todo.length ? 'Captions now show the English translation' : 'Showing English captions')
}
