// Pure timeline editing operations. Every function returns a new Project and never mutates input.
import { shiftKeys } from './anim'
import { type Clip, type Project, type Word, clipDuration, clipEnd, findAsset, uid } from './model'

export type Range = [number, number]
const EPS = 1e-4

export function mergeRanges(ranges: Range[], minGap = 0): Range[] {
  const sorted = ranges
    .filter(([a, b]) => b - a > EPS)
    .map(([a, b]) => [a, b] as Range)
    .sort((x, y) => x[0] - y[0])
  const out: Range[] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + minGap) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/** Complement of `ranges` inside [0, total]. */
export function invertRanges(ranges: Range[], total: number): Range[] {
  const out: Range[] = []
  let cur = 0
  for (const [a, b] of mergeRanges(ranges)) {
    if (a > cur + EPS) out.push([cur, Math.min(a, total)])
    cur = Math.max(cur, b)
  }
  if (total > cur + EPS) out.push([cur, total])
  return out
}

export const timelineToSource = (c: Clip, t: number): number => c.in + (t - c.start) * c.speed
export const sourceToTimeline = (c: Clip, s: number): number => c.start + (s - c.in) / c.speed

export function sliceClip(c: Clip, t0: number, t1: number): Clip {
  const first = Math.abs(t0 - c.start) < EPS
  const last = Math.abs(t1 - clipEnd(c)) < EPS
  const generated = c.kind !== 'media'
  return {
    ...c,
    id: uid('clip'),
    start: t0,
    // Text, shapes and adjustment clips have no source: their "in" stays at 0.
    in: generated ? 0 : c.freeze ? c.in : timelineToSource(c, t0),
    out: generated ? t1 - t0 : c.freeze ? c.in + (t1 - t0) : timelineToSource(c, t1),
    transform: { ...c.transform },
    filters: { ...c.filters },
    text: c.text ? { content: c.text.content, style: { ...c.text.style } } : undefined,
    keyframes: shiftKeys(c, t0 - c.start),
    fadeIn: first ? c.fadeIn : 0,
    fadeOut: last ? c.fadeOut : 0,
    transition: first ? c.transition : undefined,
    animIn: first ? c.animIn : undefined,
    animOut: last ? c.animOut : undefined
  }
}

/** Split clips that cross `time`. If clipIds is given only those clips are split. */
export function splitAt(p: Project, time: number, clipIds?: string[]): Project {
  const locked = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id))
  const clips: Clip[] = []
  for (const c of p.clips) {
    const crosses = time > c.start + 0.02 && time < clipEnd(c) - 0.02
    const wanted = clipIds ? clipIds.includes(c.id) : !locked.has(c.trackId)
    if (crosses && wanted) {
      const a = sliceClip(c, c.start, time)
      a.id = c.id // keep identity of the left half (keeps selection stable)
      clips.push(a, sliceClip(c, time, clipEnd(c)))
    } else clips.push(c)
  }
  return { ...p, clips }
}

/**
 * Remove timeline ranges from every unlocked track and close the gaps (ripple).
 * This is the primitive behind silence removal, filler removal, transcript cuts and highlights.
 */
export function removeRanges(p: Project, ranges: Range[]): Project {
  const cut = mergeRanges(ranges)
  if (!cut.length) return p
  const locked = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id))
  const removedBefore = (t: number): number => {
    let s = 0
    for (const [a, b] of cut) {
      if (b <= t + EPS) s += b - a
      else if (a < t) s += t - a
    }
    return s
  }
  const clips: Clip[] = []
  for (const c of p.clips) {
    if (locked.has(c.trackId)) {
      clips.push(c)
      continue
    }
    const s = c.start
    const e = clipEnd(c)
    const local = cut.filter(([a, b]) => b > s && a < e).map(([a, b]) => [Math.max(a, s), Math.min(b, e)] as Range)
    if (!local.length) {
      clips.push({ ...c, start: s - removedBefore(s) })
      continue
    }
    for (const [a, b] of invertRanges(
      local.map(([a, b]) => [a - s, b - s]),
      e - s
    )) {
      if (b - a < 1 / 60) continue
      const piece = sliceClip(c, s + a, s + b)
      piece.start = s + a - removedBefore(s + a)
      clips.push(piece)
    }
  }
  return { ...p, clips }
}

/** Keep only the given timeline ranges (in order) and drop everything else. */
export function keepRanges(p: Project, keep: Range[], total: number): Project {
  return removeRanges(p, invertRanges(keep, total))
}

export function deleteClips(p: Project, ids: string[], ripple: boolean): Project {
  const targets = p.clips.filter((c) => ids.includes(c.id))
  if (!ripple) return { ...p, clips: p.clips.filter((c) => !ids.includes(c.id)) }
  // Ripple delete within each affected track only.
  let clips = p.clips.filter((c) => !ids.includes(c.id))
  for (const t of [...targets].sort((a, b) => b.start - a.start)) {
    const d = clipDuration(t)
    clips = clips.map((c) => (c.trackId === t.trackId && c.start >= clipEnd(t) - EPS ? { ...c, start: c.start - d } : c))
  }
  return { ...p, clips }
}

/** Time positions of every clip edge plus 0, used for snapping. */
export function snapPoints(p: Project, excludeIds: string[] = []): number[] {
  const pts = new Set<number>([0])
  for (const c of p.clips) {
    if (excludeIds.includes(c.id)) continue
    pts.add(c.start)
    pts.add(clipEnd(c))
  }
  return [...pts].sort((a, b) => a - b)
}

export interface TimelineWord extends Word {
  /** Timeline start/end. */
  tStart: number
  tEnd: number
  clipId: string
  assetId: string
  /** Index into asset.transcript.words. */
  index: number
}

/** Words that are audible on the timeline, mapped to timeline time, sorted. */
export function timelineWords(p: Project, source: 'transcript' | 'translation' = 'transcript'): TimelineWord[] {
  const hidden = new Set(p.tracks.filter((t) => t.hidden || t.muted).map((t) => t.id))
  const out: TimelineWord[] = []
  for (const c of p.clips) {
    if (c.kind !== 'media' || c.muted || c.freeze || hidden.has(c.trackId)) continue
    const a = findAsset(p, c.assetId)
    const tr = source === 'translation' ? (a?.translation ?? a?.transcript) : a?.transcript
    if (!a || !tr) continue
    tr.words.forEach((w, index) => {
      const mid = (w.start + w.end) / 2
      if (mid < c.in || mid > c.out) return
      out.push({
        ...w,
        tStart: sourceToTimeline(c, Math.max(w.start, c.in)),
        tEnd: sourceToTimeline(c, Math.min(w.end, c.out)),
        clipId: c.id,
        assetId: a.id,
        index
      })
    })
  }
  out.sort((x, y) => x.tStart - y.tStart)
  // De-duplicate when the same speech is audible from two overlapping clips.
  return out.filter((w, i) => i === 0 || !(Math.abs(w.tStart - out[i - 1].tStart) < 0.05 && w.text === out[i - 1].text))
}

/** Gap-filled ranges covering the given words, used to cut words out of the timeline. */
export function wordCutRanges(words: TimelineWord[], all: TimelineWord[]): Range[] {
  const ranges: Range[] = []
  for (const w of words) {
    const i = all.indexOf(w)
    const prev = all[i - 1]
    const next = all[i + 1]
    // Extend the cut halfway into the surrounding pauses so the edit sounds natural.
    const a = prev ? Math.max(prev.tEnd, w.tStart - 0.08) : w.tStart
    const b = next ? Math.min(next.tStart, w.tEnd + 0.08) : w.tEnd
    ranges.push([a, b])
  }
  return mergeRanges(ranges, 0.01)
}

export const FILLER_WORDS = new Set([
  'um', 'umm', 'uh', 'uhh', 'erm', 'er', 'ah', 'hmm', 'mm', 'like', 'basically', 'actually', 'literally', 'you know', 'i mean', 'sort of', 'kind of', 'so'
])
/** Fillers that are only removed when they stand alone between pauses. */
const SOFT_FILLERS = new Set(['like', 'basically', 'actually', 'literally', 'so'])

export function normWord(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9' ]/g, '').trim()
}

/** Flag filler words in a transcript. Hard fillers always; soft fillers when surrounded by pauses. */
export function markFillers(words: Word[]): Word[] {
  return words.map((w, i) => {
    const n = normWord(w.text)
    if (!n) return w
    const prevGap = i > 0 ? w.start - words[i - 1].end : 1
    const nextGap = i < words.length - 1 ? words[i + 1].start - w.end : 1
    const pausedAround = prevGap > 0.15 && nextGap > 0.15
    const filler = (FILLER_WORDS.has(n) && !SOFT_FILLERS.has(n)) || (SOFT_FILLERS.has(n) && pausedAround)
    return { ...w, filler }
  })
}

export interface SilenceCut {
  minDuration: number
  padding: number
}

/**
 * Map per-asset source-time silences to padded timeline ranges for every audible media clip.
 * `silences` is keyed by asset id; ranges are in timeline seconds and merged.
 */
export function silenceRanges(p: Project, silences: Map<string, [number, number][]>, o: SilenceCut): Range[] {
  const skip = new Set(p.tracks.filter((t) => t.muted || t.kind === 'audio').map((t) => t.id))
  const out: Range[] = []
  for (const c of p.clips) {
    const list = c.assetId ? silences.get(c.assetId) : undefined
    if (!list || c.kind !== 'media' || c.muted || c.freeze || skip.has(c.trackId)) continue
    for (const [s0, s1] of list) {
      const a = Math.max(s0, c.in)
      const b = Math.min(s1, c.out)
      if (b - a < o.minDuration) continue
      // Keep a little air next to speech, but cut flush at the clip's own edges.
      const t0 = sourceToTimeline(c, a) + (a > c.in + EPS ? o.padding : 0)
      const t1 = sourceToTimeline(c, b) - (b < c.out - EPS ? o.padding : 0)
      if (t1 - t0 > 0.05) out.push([t0, t1])
    }
  }
  return mergeRanges(out)
}
