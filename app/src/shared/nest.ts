// Nesting: several clips become one rendered clip (faster playback on older Macs, one thing to move,
// trim and effect), and can be split back into the originals at any time.
import { type Clip, type Project, clipEnd } from './model'

export function nestRange(clips: Clip[]): [number, number] {
  return [Math.min(...clips.map((c) => c.start)), Math.max(...clips.map(clipEnd))]
}

/** Just the selected clips, for rendering the nest (captions off: they stay on the main project). */
export function nestProject(p: Project, ids: string[]): Project {
  const set = new Set(ids)
  return { ...p, clips: p.clips.filter((c) => set.has(c.id)), captions: { ...p.captions, enabled: false } }
}

/** Swap the originals for the rendered clip, remembering them inside it. */
export function applyNest(p: Project, ids: string[], nested: Clip): Project {
  const set = new Set(ids)
  const originals = p.clips.filter((c) => set.has(c.id))
  const [start] = nestRange(originals)
  return { ...p, clips: [...p.clips.filter((c) => !set.has(c.id)), { ...nested, start, nested: { clips: originals, start } }] }
}

/**
 * Put the original clips back where the nest is now. Moving the nest moves them; trimming the nest
 * keeps only the part of them still inside it.
 */
export function unnest(p: Project, id: string): Project {
  const n = p.clips.find((c) => c.id === id)
  if (!n?.nested) return p
  const shift = n.start - n.nested.start - n.in / n.speed
  const lo = n.start
  const hi = clipEnd(n)
  const back: Clip[] = []
  for (const c0 of n.nested.clips) {
    const c = { ...c0, start: c0.start + shift }
    const end = clipEnd(c)
    if (end <= lo + 1e-3 || c.start >= hi - 1e-3) continue
    // Trim to the visible window of the nest.
    if (c.start < lo) {
      const cut = (lo - c.start) * c.speed
      c.in += cut
      c.start = lo
    }
    if (end > hi) c.out -= (end - hi) * c.speed
    back.push(c)
  }
  return { ...p, clips: [...p.clips.filter((c) => c.id !== id), ...back] }
}
