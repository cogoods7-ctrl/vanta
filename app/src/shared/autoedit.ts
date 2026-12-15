// Automatic edits built from the transcript and music: punch-in zooms and cutting to the beat.
// Pure functions on the project, so they're unit-tested and undo as one step.
import { type Clip, type Keyframe, type Project, clipEnd, findAsset } from './model'
import { emphasisIndices } from './emphasis'
import { sourceToTimeline, type TimelineWord } from './timeline'

const EPS = 1e-4

// ---------- punch-in zooms ----------

export interface PunchInOptions {
  /** Zoomed scale relative to the clip's own scale, e.g. 1.15. */
  amount: number
  /** 'cut': jump between framings at sentence starts. 'smooth': slow push-in through each sentence. */
  style: 'cut' | 'smooth'
  /** Shortest time between zoom changes, seconds. */
  minGap: number
}

export const DEFAULT_PUNCH: PunchInOptions = { amount: 1.15, style: 'cut', minGap: 2.5 }

/** Moments to change framing: sentence starts, and emphasised words inside long sentences. */
export function punchPoints(words: TimelineWord[], minGap: number): number[] {
  const emph = emphasisIndices(words)
  const pts: number[] = []
  let last = -Infinity
  words.forEach((w, i) => {
    if (w.filler) return
    const prev = words[i - 1]
    const sentenceStart = !prev || /[.!?…]["”']?$/.test(prev.text) || w.tStart - prev.tEnd > 0.6
    const stress = emph.has(i) && w.tStart - last > minGap * 1.6
    if ((sentenceStart || stress) && w.tStart - last >= minGap) {
      pts.push(w.tStart)
      last = w.tStart
    }
  })
  return pts
}

/** Main-track video clips: the bottom video track with media on it. */
export function mainTrackId(p: Project): string | undefined {
  const vids = [...p.tracks].reverse().filter((t) => t.kind === 'video')
  return (vids.find((t) => p.clips.some((c) => c.trackId === t.id && c.kind === 'media')) ?? vids[0])?.id
}

export function addPunchIns(p: Project, words: TimelineWord[], o: PunchInOptions = DEFAULT_PUNCH): { project: Project; count: number } {
  const main = mainTrackId(p)
  const pts = punchPoints(words, o.minGap)
  let count = 0
  const clips = p.clips.map((c): Clip => {
    if (c.trackId !== main || c.kind !== 'media') return c
    const a = findAsset(p, c.assetId)
    if (a?.kind === 'image') return c
    const s0 = c.transform.scale
    const zoom = s0 * o.amount
    const end = clipEnd(c) - c.start
    const local = pts.map((t) => t - c.start).filter((t) => t > 0.5 && t < end - 0.3)
    // Each clip starts on the wide framing so cuts between clips read clearly.
    const keys: Keyframe[] = [{ t: 0, v: s0, ease: o.style === 'cut' ? 'hold' : 'linear' }]
    if (o.style === 'cut') {
      local.forEach((t, i) => keys.push({ t, v: i % 2 === 0 ? zoom : s0, ease: 'hold' }))
    } else {
      // Push in slowly through each segment, snap back wide at the next point.
      const bounds = [0, ...local, end]
      keys.length = 0
      for (let i = 0; i < bounds.length - 1; i++) {
        const a = bounds[i]
        const b = bounds[i + 1]
        keys.push({ t: a + (i ? 0.001 : 0), v: s0, ease: 'ease-in-out' })
        keys.push({ t: b - 0.002, v: s0 * (1 + (o.amount - 1) * 0.6), ease: 'hold' })
      }
    }
    if (keys.length < 2) return c
    count += o.style === 'cut' ? keys.length - 1 : keys.length / 2
    return { ...c, keyframes: { ...c.keyframes, scale: keys } }
  })
  return { project: { ...p, clips }, count: Math.round(count) }
}

export function clearPunchIns(p: Project): Project {
  const main = mainTrackId(p)
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (c.trackId !== main || !c.keyframes?.scale) return c
      const { scale: _drop, ...rest } = c.keyframes
      void _drop
      return { ...c, keyframes: rest }
    })
  }
}

// ---------- beats ----------

/** Beat times on the timeline, from every music clip that has detected beats. */
export function timelineBeats(p: Project): number[] {
  const out: number[] = []
  for (const c of p.clips) {
    if (c.kind !== 'media' || c.muted) continue
    const a = findAsset(p, c.assetId)
    if (!a?.beats?.length) continue
    for (const b of a.beats) if (b >= c.in - EPS && b <= c.out + EPS) out.push(sourceToTimeline(c, b))
  }
  return [...new Set(out.map((t) => Math.round(t * 1000) / 1000))].sort((x, y) => x - y)
}

const nearest = (list: number[], t: number): number => list.reduce((best, b) => (Math.abs(b - t) < Math.abs(best - t) ? b : best), list[0])

/**
 * Move every cut on the main track onto the nearest beat (within `maxShift`), trimming the clip
 * before the cut and rippling everything after it. Clips never grow past their source media.
 */
export function snapCutsToBeats(p: Project, beats: number[], maxShift = 0.6): { project: Project; moved: number } {
  const main = mainTrackId(p)
  if (!beats.length || !main) return { project: p, moved: 0 }
  const track = p.clips.filter((c) => c.trackId === main).sort((a, b) => a.start - b.start)
  let shift = 0
  let moved = 0
  const cuts: { at: number; delta: number }[] = []
  const updated = new Map<string, Clip>()
  for (let i = 0; i < track.length; i++) {
    const c = { ...track[i], start: track[i].start + shift }
    const isLast = i === track.length - 1
    const end = clipEnd(c)
    if (!isLast) {
      const b = nearest(beats, end)
      let delta = b - end
      const a = findAsset(p, c.assetId)
      const maxOut = c.kind === 'media' && a && a.kind !== 'image' ? a.duration : Infinity
      // Can't extend beyond the source; can't shrink below a few frames.
      if (delta > 0) delta = Math.min(delta, (maxOut - c.out) / c.speed)
      if (clipEnd(c) + delta - c.start < 0.2) delta = 0
      if (Math.abs(delta) <= maxShift && Math.abs(delta) > 0.01) {
        c.out = c.out + delta * c.speed
        cuts.push({ at: track[i].start + (track[i].out - track[i].in) / track[i].speed, delta })
        shift += delta
        moved++
      }
    }
    updated.set(c.id, c)
  }
  // Titles and overlays after a cut ripple with the picture; music stays put (it defines the beats).
  const audioTracks = new Set(p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id))
  const rippled = p.clips.map((c) => {
    const u = updated.get(c.id)
    if (u) return u
    if (audioTracks.has(c.trackId)) return c
    const d = cuts.filter((k) => k.at <= c.start + EPS).reduce((s, k) => s + k.delta, 0)
    return d ? { ...c, start: Math.max(0, c.start + d) } : c
  })
  return { project: { ...p, clips: rippled }, moved }
}

/**
 * Montage: lay the main-track clips back to back, each lasting `every` beats, starting at the
 * first beat. Clips too short for a slot end on the last beat they can reach.
 */
export function cutToBeat(p: Project, beats: number[], every = 2): { project: Project; count: number } {
  const main = mainTrackId(p)
  const track = p.clips.filter((c) => c.trackId === main && c.kind === 'media').sort((a, b) => a.start - b.start)
  if (!track.length || beats.length < 2) return { project: p, count: 0 }
  const grid = beats.filter((_, i) => i % Math.max(1, every) === 0)
  let t = grid[0] > 1.5 ? 0 : grid[0]
  const updated = new Map<string, Clip>()
  for (const c0 of track) {
    const a = findAsset(p, c0.assetId)
    const avail = a && a.kind !== 'image' ? (a.duration - c0.in) / c0.speed : 30
    // Next grid point at least one slot ahead that the source can still cover.
    const reach = grid.filter((b) => b > t + 0.15 && b - t <= avail + EPS)
    const end = reach.length ? (reach.find((b) => b > t + 0.15) ?? reach[0]) : t + Math.min(avail, 1)
    const c = { ...c0, start: t, out: c0.in + (end - t) * c0.speed }
    updated.set(c.id, c)
    t = end
  }
  // Clips on the main track that weren't media (rare) are left where they were.
  return { project: { ...p, clips: p.clips.map((c) => updated.get(c.id) ?? c) }, count: updated.size }
}
