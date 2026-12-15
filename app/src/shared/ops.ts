// Edit operations: the vocabulary the local AI uses to edit the timeline (and quick actions reuse).
// Ops are plain JSON: the command parser and the local language model both produce them.
import { ASPECT_PRESETS, type AspectKey, type CaptionPreset, type Project, clipEnd, newTextClip, projectDuration } from './model'
import { keepRanges, removeRanges, splitAt } from './timeline'

export type EditOp =
  | { op: 'cut'; start: number; end: number }
  | { op: 'keep_only'; ranges: { start: number; end: number }[] }
  | { op: 'split'; time: number }
  | { op: 'add_text'; text: string; start: number; end: number; position: 'top' | 'center' | 'bottom' }
  | { op: 'set_speed'; start: number; end: number; speed: number }
  | { op: 'set_volume'; target: 'all' | 'main' | 'music'; volume: number }
  | { op: 'fade'; where: 'in' | 'out' | 'both'; seconds: number }
  | { op: 'set_aspect'; aspect: AspectKey }
  | { op: 'captions'; enabled: boolean; preset?: CaptionPreset }
  | { op: 'color'; brightness?: number; contrast?: number; saturation?: number }
  | { op: 'reframe'; enabled: boolean }
  | { op: 'zoom'; scale: number }
  // Async actions the editor runs itself (they need media analysis):
  | { op: 'remove_silences' }
  | { op: 'remove_fillers' }
  | { op: 'transcribe' }
  | { op: 'find_highlights'; seconds: number }
  | { op: 'punch_ins' }
  | { op: 'auto_emoji' }
  | { op: 'beat_sync' }
  | { op: 'translate' }

const ASYNC = ['remove_silences', 'remove_fillers', 'transcribe', 'find_highlights', 'punch_ins', 'auto_emoji', 'beat_sync', 'translate'] as const
export type AsyncAction = Extract<EditOp, { op: (typeof ASYNC)[number] }>

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))

export function describeOp(o: EditOp): string {
  const t = (s: number): string => `${s.toFixed(1)}s`
  switch (o.op) {
    case 'cut': return `Cut ${t(o.start)}–${t(o.end)}`
    case 'keep_only': return `Keep ${o.ranges.length} section(s)`
    case 'split': return `Split at ${t(o.time)}`
    case 'add_text': return `Add text “${o.text}”`
    case 'set_speed': return `Speed ${o.speed}× (${t(o.start)}–${t(o.end)})`
    case 'set_volume': return `Volume ${Math.round(o.volume * 100)}% (${o.target})`
    case 'fade': return `Fade ${o.where} ${o.seconds}s`
    case 'set_aspect': return `Aspect ${o.aspect}`
    case 'captions': return o.enabled ? `Captions on${o.preset ? ` (${o.preset})` : ''}` : 'Captions off'
    case 'color': return 'Adjust colour'
    case 'reframe': return o.enabled ? 'Auto-reframe on' : 'Auto-reframe off'
    case 'zoom': return o.scale > 1 ? `Zoom ${Math.round(o.scale * 100)}%` : 'Reset zoom'
    case 'remove_silences': return 'Remove silences'
    case 'remove_fillers': return 'Remove filler words'
    case 'transcribe': return 'Transcribe'
    case 'find_highlights': return `Find best ${o.seconds}s`
    case 'punch_ins': return 'Punch-in zooms'
    case 'auto_emoji': return 'Emoji pops'
    case 'beat_sync': return 'Snap cuts to the beat'
    case 'translate': return 'English captions'
  }
}

export const isAsync = (o: EditOp): o is AsyncAction => (ASYNC as readonly string[]).includes(o.op)

/** Apply synchronous ops; async ones are returned for the editor to run in order. */
export function applyOps(p: Project, ops: EditOp[]): { project: Project; pending: AsyncAction[] } {
  const pending: AsyncAction[] = []
  for (const o of ops) {
    if (isAsync(o)) {
      pending.push(o)
      continue
    }
    p = applyOp(p, o)
  }
  return { project: p, pending }
}

export function applyOp(p: Project, o: Exclude<EditOp, AsyncAction>): Project {
  const total = projectDuration(p)
  switch (o.op) {
    case 'cut': {
      const a = clamp(Math.min(o.start, o.end), 0, total)
      const b = clamp(Math.max(o.start, o.end), 0, total)
      return b - a > 0.01 ? removeRanges(p, [[a, b]]) : p
    }
    case 'keep_only':
      return o.ranges.length ? keepRanges(p, o.ranges.map((r) => [clamp(r.start, 0, total), clamp(r.end, 0, total)]), total) : p
    case 'split':
      return splitAt(p, clamp(o.time, 0, total))
    case 'add_text': {
      const track = p.tracks.find((t) => t.kind === 'text')
      if (!track) return p
      const start = clamp(o.start, 0, Math.max(0, total - 0.1))
      const c = newTextClip(o.text.slice(0, 120), track.id, start, clamp(o.end - start, 0.3, 60))
      c.transform.y = o.position === 'top' ? -0.3 : o.position === 'bottom' ? 0.3 : 0
      return { ...p, clips: [...p.clips, c] }
    }
    case 'set_speed': {
      const speed = clamp(o.speed, 0.25, 4)
      let q = splitAt(splitAt(p, o.start), o.end)
      q = {
        ...q,
        clips: q.clips.map((c) => (c.kind === 'media' && c.start >= o.start - 0.02 && clipEnd(c) <= o.end + 0.02 ? { ...c, speed } : c))
      }
      return rippleTracks(q, p)
    }
    case 'set_volume': {
      const music = new Set(p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id))
      const v = clamp(o.volume, 0, 2)
      return {
        ...p,
        clips: p.clips.map((c) => {
          if (c.kind !== 'media') return c
          const isMusic = music.has(c.trackId)
          if (o.target === 'all' || (o.target === 'music' && isMusic) || (o.target === 'main' && !isMusic)) return { ...c, volume: v }
          return c
        })
      }
    }
    case 'fade': {
      const s = clamp(o.seconds, 0, 5)
      const media = p.clips.filter((c) => c.kind === 'media')
      if (!media.length) return p
      const first = media.reduce((a, b) => (b.start < a.start ? b : a))
      const last = media.reduce((a, b) => (clipEnd(b) > clipEnd(a) ? b : a))
      return {
        ...p,
        clips: p.clips.map((c) => ({
          ...c,
          fadeIn: (o.where === 'in' || o.where === 'both') && c.id === first.id ? s : c.fadeIn,
          fadeOut: (o.where === 'out' || o.where === 'both') && c.id === last.id ? s : c.fadeOut
        }))
      }
    }
    case 'set_aspect': {
      const preset = ASPECT_PRESETS[o.aspect]
      return preset ? { ...p, settings: { ...p.settings, width: preset.width, height: preset.height } } : p
    }
    case 'captions':
      return { ...p, captions: { ...p.captions, enabled: o.enabled, preset: o.preset ?? p.captions.preset } }
    case 'color':
      return {
        ...p,
        clips: p.clips.map((c) =>
          c.kind === 'media'
            ? {
                ...c,
                filters: {
                  brightness: o.brightness !== undefined ? clamp(o.brightness, -1, 1) : c.filters.brightness,
                  contrast: o.contrast !== undefined ? clamp(o.contrast, 0, 2) : c.filters.contrast,
                  saturation: o.saturation !== undefined ? clamp(o.saturation, 0, 3) : c.filters.saturation
                }
              }
            : c
        )
      }
    case 'reframe':
      return { ...p, clips: p.clips.map((c) => (c.kind === 'media' ? { ...c, reframe: o.enabled } : c)) }
    case 'zoom': {
      const scale = clamp(o.scale, 1, 3)
      const main = new Set(p.tracks.filter((t) => t.kind === 'video').map((t) => t.id))
      return { ...p, clips: p.clips.map((c) => (c.kind === 'media' && main.has(c.trackId) ? { ...c, transform: { ...c.transform, scale } } : c)) }
    }
  }
}

/** After a speed change, close or open gaps on each track so following clips stay attached. */
function rippleTracks(next: Project, before: Project): Project {
  const clips = [...next.clips]
  for (const t of next.tracks) {
    const onTrack = clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start)
    const orig = before.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start)
    // Preserve original gaps between consecutive clips.
    const gaps = new Map<number, number>()
    for (let i = 1; i < orig.length; i++) gaps.set(Math.round(orig[i].start * 1000), orig[i].start - clipEnd(orig[i - 1]))
    for (let i = 1; i < onTrack.length; i++) {
      const prev = onTrack[i - 1]
      const gap = Math.max(0, gaps.get(Math.round(onTrack[i].start * 1000)) ?? onTrack[i].start - clipEnd(prev))
      const c = onTrack[i]
      const idx = clips.indexOf(c)
      onTrack[i] = clips[idx] = { ...c, start: clipEnd(prev) + gap }
    }
  }
  return { ...next, clips }
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

/** Keep only well-formed ops (language-model output is untrusted). */
export function validateOps(raw: unknown): EditOp[] {
  if (!Array.isArray(raw)) return []
  const out: EditOp[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    switch (o.op) {
      case 'cut': if (num(o.start) && num(o.end)) out.push({ op: 'cut', start: o.start, end: o.end }); break
      case 'keep_only': {
        const ranges = Array.isArray(o.ranges) ? o.ranges.filter((x): x is { start: number; end: number } => !!x && num(x.start) && num(x.end) && x.end > x.start) : []
        if (ranges.length) out.push({ op: 'keep_only', ranges: ranges.map(({ start, end }) => ({ start, end })) })
        break
      }
      case 'split': if (num(o.time)) out.push({ op: 'split', time: o.time }); break
      case 'add_text':
        if (typeof o.text === 'string' && o.text.trim() && num(o.start))
          out.push({ op: 'add_text', text: o.text.trim().slice(0, 120), start: o.start, end: num(o.end) ? o.end : o.start + 3, position: oneOf(o.position, ['top', 'center', 'bottom'] as const) ? o.position : 'center' })
        break
      case 'set_speed': if (num(o.speed) && num(o.start) && num(o.end)) out.push({ op: 'set_speed', start: o.start, end: o.end, speed: o.speed }); break
      case 'set_volume': if (num(o.volume)) out.push({ op: 'set_volume', target: oneOf(o.target, ['all', 'main', 'music'] as const) ? o.target : 'all', volume: o.volume }); break
      case 'fade': out.push({ op: 'fade', where: oneOf(o.where, ['in', 'out', 'both'] as const) ? o.where : 'both', seconds: num(o.seconds) ? o.seconds : 1 }); break
      case 'set_aspect': if (oneOf(o.aspect, ['9:16', '4:5', '1:1', '16:9'] as const)) out.push({ op: 'set_aspect', aspect: o.aspect }); break
      case 'captions': out.push({ op: 'captions', enabled: o.enabled !== false, ...(oneOf(o.preset, ['bold-pop', 'clean', 'karaoke', 'minimal'] as const) ? { preset: o.preset } : {}) }); break
      case 'color': {
        const c: Extract<EditOp, { op: 'color' }> = { op: 'color' }
        if (num(o.brightness)) c.brightness = o.brightness
        if (num(o.contrast)) c.contrast = o.contrast
        if (num(o.saturation)) c.saturation = o.saturation
        if (Object.keys(c).length > 1) out.push(c)
        break
      }
      case 'reframe': out.push({ op: 'reframe', enabled: o.enabled !== false }); break
      case 'zoom': if (num(o.scale)) out.push({ op: 'zoom', scale: o.scale }); break
      case 'remove_silences': case 'remove_fillers': case 'transcribe': case 'punch_ins': case 'auto_emoji': case 'beat_sync': case 'translate': out.push({ op: o.op }); break
      case 'find_highlights': out.push({ op: 'find_highlights', seconds: num(o.seconds) ? Math.max(5, Math.min(180, o.seconds)) : 30 }); break
    }
  }
  return out
}
