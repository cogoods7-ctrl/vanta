// B-roll suggestions: match what's being said (CLIP text embedding of each phrase) against the
// shots in your other imported videos, and offer the best fits as overlays. All on-device.
import { mainTrackId } from '@shared/autoedit'
import { type Clip, findAsset, newMediaClip, uid } from '@shared/model'
import { timelineWords, type TimelineWord } from '@shared/timeline'
import { useStore } from '../store'
import { callWorker } from './client'
import { indexAsset } from './scenes'
import { transcribeProject } from './transcribe'

const S = useStore.getState

export interface BrollSuggestion {
  /** Timeline range of the phrase. */
  start: number
  end: number
  phrase: string
  assetId: string
  assetName: string
  /** Source time of the matching shot. */
  t: number
  score: number
  thumb?: string
}

/** Phrases of 1.5–6 s, split at sentence ends, commas and pauses. */
export function phrases(words: TimelineWord[]): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = []
  let cur: TimelineWord[] = []
  const flush = (): void => {
    const spoken = cur.filter((w) => !w.filler)
    if (spoken.length >= 3) out.push({ start: spoken[0].tStart, end: spoken[spoken.length - 1].tEnd, text: spoken.map((w) => w.text).join(' ') })
    cur = []
  }
  for (const w of words) {
    const prev = cur[cur.length - 1]
    if (prev && (w.tStart - prev.tEnd > 0.6 || w.tEnd - cur[0].tStart > 6)) flush()
    cur.push(w)
    if (/[.!?,;:]["”']?$/.test(w.text) && w.tEnd - cur[0].tStart > 1.5) flush()
  }
  flush()
  return out
}

const dot = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0)

export async function suggestBroll(limit = 8): Promise<BrollSuggestion[]> {
  if (!timelineWords(S().project).length) await transcribeProject()
  const p0 = S().project
  const main = mainTrackId(p0)
  const speakers = new Set(p0.clips.filter((c) => c.trackId === main).map((c) => c.assetId))
  const library = p0.assets.filter((a) => a.kind === 'video' && !speakers.has(a.id))
  if (!library.length) throw new Error('Import some other videos (B-roll) first — they don’t need to be on the timeline')
  for (const a of library) {
    if (a.scenes?.length) continue
    const scenes = await indexAsset(a)
    S().patchAsset(a.id, { scenes })
  }
  const p = S().project
  const list = phrases(timelineWords(p))
  if (!list.length) return []
  const emb: number[][] = []
  for (let i = 0; i < list.length; i += 16)
    emb.push(...(await callWorker<number[][]>({ type: 'embed-text', texts: list.slice(i, i + 16).map((x) => x.text.slice(0, 200)) })))
  const cands: BrollSuggestion[] = []
  list.forEach((ph, i) => {
    let best: BrollSuggestion | null = null
    for (const a of p.assets.filter((x) => library.some((l) => l.id === x.id))) {
      for (const f of a.scenes ?? []) {
        const score = dot(emb[i], f.embedding)
        if (!best || score > best.score) best = { start: ph.start, end: ph.end, phrase: ph.text, assetId: a.id, assetName: a.name, t: f.t, score }
      }
    }
    if (best) cands.push(best)
  })
  // CLIP similarities are only meaningful relative to each other: keep the clearly better matches.
  const sorted = [...cands].sort((a, b) => b.score - a.score)
  const cutoff = Math.max(0.2, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.4))]?.score ?? 0)
  const picked: BrollSuggestion[] = []
  for (const c of sorted) {
    if (c.score < cutoff && picked.length >= 2) break
    if (picked.some((x) => Math.abs(x.start - c.start) < 3 || (x.assetId === c.assetId && Math.abs(x.t - c.t) < 3))) continue
    picked.push(c)
    if (picked.length >= limit) break
  }
  picked.sort((a, b) => a.start - b.start)
  for (const a of library) {
    const mine = picked.filter((h) => h.assetId === a.id)
    if (!mine.length) continue
    const jpegs = await window.vanta.grabFrames(a, mine.map((h) => h.t), 200)
    mine.forEach((h, i) => (h.thumb = URL.createObjectURL(new Blob([jpegs[i] as BlobPart], { type: 'image/jpeg' }))))
  }
  return picked
}

/** Put a suggestion on the overlay track over its phrase (muted, full frame, short fades). */
export function insertBroll(s: BrollSuggestion): void {
  const p = S().project
  const a = findAsset(p, s.assetId)
  if (!a) return
  const main = mainTrackId(p)
  const order = p.tracks.findIndex((t) => t.id === main)
  // The video track just above the main one (tracks are listed top to bottom).
  let track = [...p.tracks.slice(0, Math.max(0, order))].reverse().find((t) => t.kind === 'video')
  const len = Math.max(1.5, Math.min(4, s.end - s.start))
  const free = (id: string): boolean => !p.clips.some((c) => c.trackId === id && c.start < s.start + len && c.start + (c.out - c.in) / c.speed > s.start)
  const tracks = [...p.tracks]
  if (!track || !free(track.id)) {
    track = { id: uid('video'), kind: 'video', name: 'B-roll', muted: false, hidden: false, locked: false }
    tracks.splice(Math.max(0, order), 0, track)
  }
  const c: Clip = { ...newMediaClip(a, track.id, s.start), muted: true, volume: 0, fadeIn: 0.15, fadeOut: 0.15, label: `B-roll · ${a.name}` }
  c.in = Math.max(0, Math.min(a.duration - len, s.t - len / 3))
  c.out = Math.min(a.duration, c.in + len)
  S().commit((q) => ({ ...q, tracks, clips: [...q.clips, c] }), { label: 'Add B-roll' })
  S().select([c.id])
}
