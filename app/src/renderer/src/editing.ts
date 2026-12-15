// Editing actions beyond the basics: keyframes, transitions, linking, freeze/reverse/ramps,
// grouping, clipboard, markers, tracks, shapes/templates, looks and colour matching.
import { evalKeys, setKey, transitionIn, prevClip } from '@shared/anim'
import { type Look } from '@shared/grade'
import {
  type AnimProp,
  type Asset,
  type Clip,
  type ColorGrade,
  type Project,
  type ShapeSpec,
  type TextStyle,
  type Track,
  type TrackKind,
  type TransitionType,
  DEFAULT_TEXT_STYLE,
  clipDuration,
  clipEnd,
  defaultGrade,
  findAsset,
  newAdjustmentClip,
  newShapeClip,
  newTextClip,
  projectDuration,
  uid
} from '@shared/model'
import { splitAt } from '@shared/timeline'
import { useStore } from './store'

const S = useStore.getState
const FRAME = 1 / 60

export const selectedClips = (): Clip[] => S().project.clips.filter((c) => S().selection.includes(c.id))
export const clipById = (id: string): Clip | undefined => S().project.clips.find((c) => c.id === id)

function replaceClips(p: Project, map: Map<string, Clip | Clip[] | null>, extra: Clip[] = []): Project {
  const out: Clip[] = []
  for (const c of p.clips) {
    if (!map.has(c.id)) out.push(c)
    else {
      const r = map.get(c.id)
      if (Array.isArray(r)) out.push(...r)
      else if (r) out.push(r)
    }
  }
  return { ...p, clips: [...out, ...extra] }
}

/** Shift clips on `trackId` that start at or after `from` by `dt` seconds. */
function rippleTrack(p: Project, trackId: string, from: number, dt: number, except: string[] = []): Project {
  return { ...p, clips: p.clips.map((c) => (c.trackId === trackId && c.start >= from - 1e-4 && !except.includes(c.id) ? { ...c, start: Math.max(0, c.start + dt) } : c)) }
}

// ---------- keyframes ----------

export const BASE: Record<AnimProp, (c: Clip) => number> = {
  x: (c) => c.transform.x,
  y: (c) => c.transform.y,
  scale: (c) => c.transform.scale,
  rotation: (c) => c.transform.rotation,
  opacity: (c) => c.opacity ?? 1,
  volume: (c) => c.volume
}

/** Playhead position inside the clip (seconds from its start), clamped. */
export function localTime(c: Clip): number {
  return Math.max(0, Math.min(clipDuration(c), S().playhead - c.start))
}

export function valueAt(c: Clip, prop: AnimProp, local = localTime(c)): number {
  return evalKeys(c.keyframes?.[prop], local, BASE[prop](c))
}

export function keyAt(c: Clip, prop: AnimProp, local = localTime(c)): boolean {
  return !!c.keyframes?.[prop]?.some((k) => Math.abs(k.t - local) <= FRAME * 1.5)
}

function withBase(c: Clip, prop: AnimProp, v: number): Partial<Clip> {
  switch (prop) {
    case 'x': return { transform: { ...c.transform, x: v } }
    case 'y': return { transform: { ...c.transform, y: v } }
    case 'scale': return { transform: { ...c.transform, scale: v } }
    case 'rotation': return { transform: { ...c.transform, rotation: v } }
    case 'opacity': return { opacity: v }
    case 'volume': return { volume: v }
  }
}

/** Change a property: sets a keyframe at the playhead when the property is animated, else the base value. */
export function setProp(clipId: string, prop: AnimProp, v: number, coalesce = prop as string): void {
  S().updateClip(
    clipId,
    (c) => {
      const keys = c.keyframes?.[prop]
      if (keys?.length) return { keyframes: { ...c.keyframes, [prop]: setKey(keys, localTime(c), v) } }
      return withBase(c, prop, v)
    },
    coalesce
  )
}

/** Add a keyframe at the playhead (current value), or remove the one that is there. */
export function toggleKey(clipId: string, prop: AnimProp): void {
  const c = clipById(clipId)
  if (!c) return
  const t = localTime(c)
  const keys = c.keyframes?.[prop] ?? []
  if (keyAt(c, prop, t)) {
    const rest = keys.filter((k) => Math.abs(k.t - t) > FRAME * 1.5)
    S().updateClip(clipId, (x) => ({ keyframes: { ...x.keyframes, [prop]: rest }, ...(rest.length ? {} : withBase(x, prop, valueAt(x, prop, t))) }))
    S().commit((p) => p, { label: 'Remove keyframe' })
  } else {
    S().commit(
      (p) => ({ ...p, clips: p.clips.map((x) => (x.id === clipId ? { ...x, keyframes: { ...x.keyframes, [prop]: setKey(keys, t, valueAt(x, prop, t)) } } : x)) }),
      { label: 'Add keyframe' }
    )
  }
}

export function clearKeys(clipId: string, prop?: AnimProp): void {
  S().commit(
    (p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (c.id !== clipId) return c
        if (!prop) return { ...c, keyframes: undefined }
        const t = localTime(c)
        return { ...c, ...withBase(c, prop, valueAt(c, prop, t)), keyframes: { ...c.keyframes, [prop]: [] } }
      })
    }),
    { label: 'Clear keyframes' }
  )
}

/** Move the playhead to the previous/next keyframe of a clip (any property). */
export function jumpKey(clipId: string, dir: -1 | 1, prop?: AnimProp): void {
  const c = clipById(clipId)
  if (!c?.keyframes) return
  const t = localTime(c)
  const times = Object.entries(c.keyframes)
    .filter(([k]) => !prop || k === prop)
    .flatMap(([, ks]) => (ks ?? []).map((k) => k.t))
    .sort((a, b) => a - b)
  const next = dir > 0 ? times.find((x) => x > t + FRAME) : [...times].reverse().find((x) => x < t - FRAME)
  if (next !== undefined) S().setPlayhead(c.start + next)
}

// ---------- transitions ----------

export function setTransition(clipId: string, type: TransitionType | null, duration = 0.5): void {
  S().commit(
    (p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, transition: type ? { type, duration } : undefined } : c)) }),
    { label: type ? 'Add transition' : 'Remove transition' }
  )
}

/** Put a transition on every cut of the selected clips' tracks (or the main track). */
export function transitionAllCuts(type: TransitionType, duration = 0.5): number {
  const p = S().project
  const sel = selectedClips()
  const tracks = new Set(sel.length ? sel.map((c) => c.trackId) : [[...p.tracks].reverse().find((t) => t.kind === 'video')?.id])
  let n = 0
  S().commit(
    (q) => ({
      ...q,
      clips: q.clips.map((c) => {
        if (!tracks.has(c.trackId) || !prevClip(q, c)) return c
        n++
        return { ...c, transition: { type, duration } }
      })
    }),
    { label: 'Add transitions' }
  )
  return n
}

export const canTransition = (p: Project, c: Clip): boolean => !!prevClip(p, c)
export { transitionIn }

// ---------- linking and structure ----------

function audioTrackFor(p: Project, start: number, end: number, avoid?: string): { p: Project; id: string } {
  const free = p.tracks.find((t) => t.kind === 'audio' && t.id !== avoid && !p.clips.some((c) => c.trackId === t.id && c.start < end - 1e-3 && clipEnd(c) > start + 1e-3))
  if (free) return { p, id: free.id }
  const n = p.tracks.filter((t) => t.kind === 'audio').length + 1
  const track: Track = { id: uid('trk'), kind: 'audio', name: `Audio ${n}`, muted: false, hidden: false, locked: false }
  return { p: { ...p, tracks: [...p.tracks, track] }, id: track.id }
}

/** Move a video clip's sound to its own clip on an audio track (for J/L cuts). */
export function detachAudio(): void {
  S().commit(
    (p) => {
      let q = p
      for (const c of selectedClips()) {
        const a = findAsset(q, c.assetId)
        if (c.kind !== 'media' || !a?.hasAudio || a.kind !== 'video' || c.muted || c.linkId) continue
        const r = audioTrackFor(q, c.start, clipEnd(c))
        q = r.p
        const link = uid('lnk')
        const audio: Clip = { ...c, id: uid('clip'), trackId: r.id, linkId: link, reframe: undefined, transition: undefined, label: `${a.name} audio` }
        q = { ...q, clips: [...q.clips.map((x) => (x.id === c.id ? { ...x, muted: true, linkId: link } : x)), audio] }
      }
      return q
    },
    { label: 'Detach audio' }
  )
}

export function unlink(): void {
  const links = new Set(selectedClips().map((c) => c.linkId).filter(Boolean))
  S().commit((p) => ({ ...p, clips: p.clips.map((c) => (c.linkId && links.has(c.linkId) ? { ...c, linkId: undefined } : c)) }), { label: 'Unlink' })
}

/** Hold the frame at the playhead for `seconds`, pushing later clips on the track along. */
export function freezeFrame(seconds = 2): void {
  const t = S().playhead
  const c = selectedClips().find((x) => x.kind === 'media' && t > x.start && t < clipEnd(x)) ??
    S().project.clips.find((x) => x.kind === 'media' && t >= x.start && t < clipEnd(x) && S().project.tracks.find((tr) => tr.id === x.trackId)?.kind === 'video')
  if (!c) return S().notify('Put the playhead over a video clip first.', 'error')
  const a = findAsset(S().project, c.assetId)
  if (a?.kind !== 'video') return S().notify('Freeze frame works on video clips.', 'error')
  S().commit(
    (p) => {
      let q = rippleTrack(p, c.trackId, t + 1e-3, seconds)
      q = splitAt(q, t, [c.id])
      // After the split, everything right of the cut moved; put the second half after the freeze.
      const right = q.clips.find((x) => x.trackId === c.trackId && Math.abs(x.start - t) < 1e-3 && x.id !== c.id)
      if (right) q = { ...q, clips: q.clips.map((x) => (x.id === right.id ? { ...x, start: t + seconds } : x)) }
      const src = c.in + (t - c.start) * c.speed
      const freeze: Clip = { ...c, id: uid('clip'), start: t, in: src, out: src + seconds, speed: 1, freeze: true, muted: true, fadeIn: 0, fadeOut: 0, transition: undefined, keyframes: undefined, linkId: undefined, label: 'Freeze frame' }
      return { ...q, clips: [...q.clips, freeze] }
    },
    { label: 'Freeze frame' }
  )
}

/** Replace a clip's media with a reversed or stabilised copy (rendered in the background). */
export async function deriveClip(kind: 'reverse' | 'stabilize'): Promise<void> {
  const c = selectedClips().find((x) => x.kind === 'media')
  const a = c && findAsset(S().project, c.assetId)
  if (!c || a?.kind !== 'video') return S().notify('Select a video clip first.', 'error')
  const src = a.derivedFrom && a.derivedFrom.kind === kind ? findAsset(S().project, a.derivedFrom.assetId) : undefined
  // Toggling "reverse" again goes back to the original.
  if (src && a.derivedFrom) {
    const d = a.derivedFrom
    S().updateClip(c.id, { assetId: src.id, in: d.in + (kind === 'reverse' ? d.out - d.in - c.out : c.in), out: d.in + (kind === 'reverse' ? d.out - d.in - c.in : c.out) })
    return
  }
  S().notify(kind === 'reverse' ? 'Reversing clip…' : 'Stabilising clip… this can take a while on long clips.')
  const derived = await window.vanta.deriveMedia(a, kind, c.in, c.out)
  if (!derived) return S().notify(`Could not ${kind === 'reverse' ? 'reverse' : 'stabilise'} the clip.`, 'error')
  const dur = c.out - c.in
  S().commit(
    (p) => ({
      ...p,
      assets: p.assets.some((x) => x.id === derived.id) ? p.assets : [...p.assets, derived],
      clips: p.clips.map((x) => (x.id === c.id ? { ...x, assetId: derived.id, in: 0, out: Math.min(dur, derived.duration), reframe: false } : x))
    }),
    { label: kind === 'reverse' ? 'Reverse clip' : 'Stabilise clip' }
  )
  window.vanta.prepareAsset(derived)
}

export const SPEED_RAMPS: { id: string; label: string; speeds: number[] }[] = [
  { id: 'montage', label: 'Montage', speeds: [1, 1.5, 3, 4, 3, 1.5, 1, 1] },
  { id: 'hero', label: 'Hero (slow middle)', speeds: [1, 1, 0.6, 0.35, 0.35, 0.6, 1, 1] },
  { id: 'bullet', label: 'Bullet time', speeds: [2, 2, 0.25, 0.25, 0.25, 0.25, 2, 2] },
  { id: 'flash-in', label: 'Flash in', speeds: [5, 4, 3, 2, 1.5, 1, 1, 1] },
  { id: 'flash-out', label: 'Flash out', speeds: [1, 1, 1, 1.5, 2, 3, 4, 5] },
  { id: 'jump-cut', label: 'Speed bump', speeds: [1, 1, 1, 3, 3, 1, 1, 1] }
]

/** Speed ramp: the clip becomes 8 pieces of equal source length with stepped speeds. */
export function speedRamp(id: string): void {
  const ramp = SPEED_RAMPS.find((r) => r.id === id)
  const c = selectedClips().find((x) => x.kind === 'media')
  const a = c && findAsset(S().project, c.assetId)
  if (!ramp || !c || a?.kind !== 'video') return S().notify('Select a video clip first.', 'error')
  const n = ramp.speeds.length
  const srcLen = (c.out - c.in) / n
  const pieces: Clip[] = []
  let t = c.start
  ramp.speeds.forEach((sp, i) => {
    const piece: Clip = {
      ...c,
      id: i === 0 ? c.id : uid('clip'),
      start: t,
      in: c.in + i * srcLen,
      out: c.in + (i + 1) * srcLen,
      speed: c.speed * sp,
      fadeIn: i === 0 ? c.fadeIn : 0,
      fadeOut: i === n - 1 ? c.fadeOut : 0,
      transition: i === 0 ? c.transition : undefined,
      keyframes: undefined,
      linkId: undefined,
      groupId: c.groupId ?? `ramp_${c.id}`,
      label: `${a.name} · ${Math.round(c.speed * sp * 100) / 100}×`
    }
    pieces.push(piece)
    t += (piece.out - piece.in) / piece.speed
  })
  const delta = t - clipEnd(c)
  S().commit((p) => {
    const q = rippleTrack(p, c.trackId, clipEnd(c) - 1e-3, delta, [c.id])
    return replaceClips(q, new Map([[c.id, pieces]]))
  }, { label: `Speed ramp: ${ramp.label}` })
  S().select(pieces.map((x) => x.id))
}

// ---------- groups and clipboard ----------

export function group(): void {
  const sel = selectedClips()
  if (sel.length < 2) return
  const g = uid('grp')
  S().commit((p) => ({ ...p, clips: p.clips.map((c) => (S().selection.includes(c.id) ? { ...c, groupId: g } : c)) }), { label: 'Group' })
}

export function ungroup(): void {
  const groups = new Set(selectedClips().map((c) => c.groupId).filter(Boolean))
  S().commit((p) => ({ ...p, clips: p.clips.map((c) => (c.groupId && groups.has(c.groupId) ? { ...c, groupId: undefined } : c)) }), { label: 'Ungroup' })
}

/** Selection expanded to whole groups and linked clips. */
export function expandSelection(ids: string[], p = S().project): string[] {
  const picked = p.clips.filter((c) => ids.includes(c.id))
  const groups = new Set(picked.map((c) => c.groupId).filter(Boolean))
  const links = new Set(picked.map((c) => c.linkId).filter(Boolean))
  return p.clips.filter((c) => ids.includes(c.id) || (c.groupId && groups.has(c.groupId)) || (c.linkId && links.has(c.linkId))).map((c) => c.id)
}

export function copy(cut = false): void {
  const sel = selectedClips()
  if (!sel.length) return
  S().set({ clipboard: sel.map((c) => ({ ...c })), attrClipboard: sel[0] })
  if (cut) {
    const ids = sel.map((c) => c.id)
    S().commit((p) => ({ ...p, clips: p.clips.filter((c) => !ids.includes(c.id)) }), { label: 'Cut' })
  }
}

export function paste(): void {
  const clips = S().clipboard
  if (!clips.length) return
  const t0 = Math.min(...clips.map((c) => c.start))
  const at = S().playhead
  const groupMap = new Map<string, string>()
  const linkMap = new Map<string, string>()
  const fresh = clips.map((c) => ({
    ...c,
    id: uid('clip'),
    start: at + (c.start - t0),
    groupId: c.groupId ? groupMap.get(c.groupId) ?? (groupMap.set(c.groupId, uid('grp')), groupMap.get(c.groupId)) : undefined,
    linkId: c.linkId ? linkMap.get(c.linkId) ?? (linkMap.set(c.linkId, uid('lnk')), linkMap.get(c.linkId)) : undefined
  }))
  S().commit((p) => {
    // Push pasted clips right on tracks where they would overlap.
    let q = p
    for (const c of fresh) {
      const end = clipEnd(c)
      if (q.clips.some((o) => o.trackId === c.trackId && o.start < end - 1e-3 && clipEnd(o) > c.start + 1e-3)) q = rippleTrack(q, c.trackId, c.start, clipDuration(c))
    }
    return { ...q, clips: [...q.clips, ...fresh] }
  }, { label: 'Paste' })
  S().select(fresh.map((c) => c.id))
}

export type AttrKind = 'all' | 'color' | 'transform' | 'audio' | 'effects'

export function pasteAttributes(kind: AttrKind): void {
  const src = S().attrClipboard
  if (!src) return S().notify('Copy a clip first (⌘C).', 'error')
  const pick = (c: Clip): Partial<Clip> => {
    const color = { filters: { ...src.filters }, grade: src.grade ? structuredClone(src.grade) : undefined }
    const transform = { transform: { ...src.transform }, fit: src.fit, crop: src.crop, flipH: src.flipH, flipV: src.flipV, opacity: src.opacity, keyframes: c.kind === src.kind ? structuredClone(src.keyframes) : c.keyframes }
    const audio = { volume: src.volume, audioFx: src.audioFx ? { ...src.audioFx } : undefined, fadeIn: src.fadeIn, fadeOut: src.fadeOut }
    const effects = { blend: src.blend, mask: src.mask, chroma: src.chroma, blur: src.blur, animIn: src.animIn, animOut: src.animOut }
    if (kind === 'color') return color
    if (kind === 'transform') return transform
    if (kind === 'audio') return audio
    if (kind === 'effects') return effects
    return { ...color, ...transform, ...audio, ...effects, ...(c.kind === 'text' && src.kind === 'text' && c.text && src.text ? { text: { content: c.text.content, style: { ...src.text.style } } } : {}) }
  }
  const ids = S().selection
  S().commit((p) => ({ ...p, clips: p.clips.map((c) => (ids.includes(c.id) && c.id !== src.id ? { ...c, ...pick(c) } : c)) }), { label: 'Paste attributes' })
}

// ---------- markers ----------

const MARKER_COLORS = ['#ffd400', '#5ee6a8', '#5aa8ff', '#ff6b8a', '#c58cff']

export function addMarker(label?: string): void {
  const t = S().playhead
  S().commit((p) => {
    const list = p.markers ?? []
    if (list.some((m) => Math.abs(m.t - t) < 0.02)) return p
    return { ...p, markers: [...list, { id: uid('mk'), t, label: label ?? `Marker ${list.length + 1}`, color: MARKER_COLORS[list.length % MARKER_COLORS.length] }].sort((a, b) => a.t - b.t) }
  }, { label: 'Add marker' })
}

export function updateMarker(id: string, patch: { label?: string; color?: string; t?: number }): void {
  S().commit((p) => ({ ...p, markers: (p.markers ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)) }), { coalesce: `marker:${id}`, label: 'Edit marker' })
}

export function removeMarker(id: string): void {
  S().commit((p) => ({ ...p, markers: (p.markers ?? []).filter((m) => m.id !== id) }), { label: 'Remove marker' })
}

export function jumpMarker(dir: -1 | 1): void {
  const t = S().playhead
  const ms = (S().project.markers ?? []).map((m) => m.t)
  const pts = [...ms, ...S().project.clips.flatMap((c) => [c.start, clipEnd(c)])].sort((a, b) => a - b)
  const next = dir > 0 ? pts.find((x) => x > t + 1e-3) : [...pts].reverse().find((x) => x < t - 1e-3)
  if (next !== undefined) S().setPlayhead(next)
}

// ---------- tracks ----------

export function addTrack(kind: TrackKind): void {
  S().commit((p) => {
    const n = p.tracks.filter((t) => t.kind === kind).length + 1
    const track: Track = { id: uid('trk'), kind, name: kind === 'video' ? `Video ${n}` : kind === 'audio' ? `Audio ${n}` : `Text ${n}`, muted: false, hidden: false, locked: false }
    // Visual tracks go on top of their kind's group; audio at the bottom.
    const tracks = [...p.tracks]
    if (kind === 'audio') tracks.push(track)
    else {
      const i = tracks.findIndex((t) => t.kind === kind)
      tracks.splice(i < 0 ? 0 : i, 0, track)
    }
    return { ...p, tracks }
  }, { label: 'Add track' })
}

export function removeTrack(id: string): void {
  const p = S().project
  const count = p.clips.filter((c) => c.trackId === id).length
  const kindLeft = p.tracks.filter((t) => t.kind === p.tracks.find((x) => x.id === id)?.kind).length
  if (kindLeft <= 1) return S().notify('Every project keeps at least one track of each kind.', 'error')
  if (count && !confirm(`Delete this track and its ${count} clip${count === 1 ? '' : 's'}?`)) return
  S().commit((q) => ({ ...q, tracks: q.tracks.filter((t) => t.id !== id), clips: q.clips.filter((c) => c.trackId !== id) }), { label: 'Delete track' })
}

export function moveTrack(id: string, dir: -1 | 1): void {
  S().commit((p) => {
    const i = p.tracks.findIndex((t) => t.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= p.tracks.length) return p
    const tracks = [...p.tracks]
    ;[tracks[i], tracks[j]] = [tracks[j], tracks[i]]
    return { ...p, tracks }
  }, { label: 'Move track' })
}

export function renameTrack(id: string, name: string): void {
  S().commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, name } : t)) }), { coalesce: `track:${id}`, label: 'Rename track' })
}

// ---------- adding elements ----------

function freeTrack(p: Project, kind: TrackKind, start: number, end: number): { p: Project; id: string } {
  const free = p.tracks.find((t) => t.kind === kind && !t.locked && !p.clips.some((c) => c.trackId === t.id && c.start < end - 1e-3 && clipEnd(c) > start + 1e-3))
  if (free) return { p, id: free.id }
  const n = p.tracks.filter((t) => t.kind === kind).length + 1
  const track: Track = { id: uid('trk'), kind, name: kind === 'text' ? `Text ${n}` : `Video ${n}`, muted: false, hidden: false, locked: false }
  return { p: { ...p, tracks: [track, ...p.tracks] }, id: track.id }
}

function addClips(make: (trackFor: (kind: TrackKind, dur: number) => string) => Clip[], label: string): Clip[] {
  let made: Clip[] = []
  S().commit((p) => {
    let q = p
    const at = S().playhead
    made = make((kind, dur) => {
      const r = freeTrack(q, kind, at, at + dur)
      q = r.p
      return r.id
    })
    return { ...q, clips: [...q.clips, ...made] }
  }, { label })
  S().select(made.map((c) => c.id))
  return made
}

export function addTextClip(content: string, style: Partial<TextStyle> = {}, patch: Partial<Clip> = {}): Clip {
  return addClips((track) => {
    const c = newTextClip(content, track('text', 3), S().playhead, 3)
    c.text = { content, style: { ...DEFAULT_TEXT_STYLE, ...style } }
    Object.assign(c, patch)
    return [c]
  }, 'Add text')[0]
}

export const SHAPES: { id: string; label: string; spec: ShapeSpec }[] = [
  { id: 'rect', label: 'Rectangle', spec: { type: 'rect', width: 600, height: 340, fill: '#ffffff', stroke: null, strokeWidth: 0, radius: 0 } },
  { id: 'rounded', label: 'Rounded', spec: { type: 'rect', width: 600, height: 340, fill: '#ffffff', stroke: null, strokeWidth: 0, radius: 48 } },
  { id: 'pill', label: 'Pill', spec: { type: 'rect', width: 640, height: 140, fill: '#ff2d55', stroke: null, strokeWidth: 0, radius: 70 } },
  { id: 'circle', label: 'Circle', spec: { type: 'ellipse', width: 360, height: 360, fill: '#ffffff', stroke: null, strokeWidth: 0, radius: 0 } },
  { id: 'frame', label: 'Frame', spec: { type: 'rect', width: 900, height: 900, fill: null, stroke: '#ffffff', strokeWidth: 12, radius: 24 } },
  { id: 'ring', label: 'Ring', spec: { type: 'ellipse', width: 360, height: 360, fill: null, stroke: '#ffffff', strokeWidth: 14, radius: 0 } },
  { id: 'line', label: 'Line', spec: { type: 'line', width: 700, height: 12, fill: '#ffffff', stroke: null, strokeWidth: 12, radius: 0 } },
  { id: 'bar', label: 'Bar', spec: { type: 'rect', width: 1080, height: 220, fill: '#000000', stroke: null, strokeWidth: 0, radius: 0 } }
]

export function addShape(id: string): void {
  const s = SHAPES.find((x) => x.id === id)
  if (!s) return
  addClips((track) => [newShapeClip({ ...s.spec }, track('video', 3), S().playhead, 3)], 'Add shape')
}

export function addEmoji(e: string): void {
  addTextClip(e, { size: 200, strokeWidth: 0, bold: false }, { animIn: { type: 'pop', duration: 0.35 }, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, label: e })
}

export function addAdjustment(): void {
  const end = Math.max(projectDuration(S().project), S().playhead + 5)
  addClips((track) => [newAdjustmentClip(track('video', end - S().playhead), S().playhead, Math.min(5, end - S().playhead))], 'Add adjustment layer')
}

export const TEMPLATES: { id: string; label: string; note: string }[] = [
  { id: 'lower-third', label: 'Lower third', note: 'Name bar that slides in' },
  { id: 'big-title', label: 'Big title', note: 'Bold title that pops' },
  { id: 'chapter', label: 'Chapter', note: 'Label + heading' },
  { id: 'quote', label: 'Quote card', note: 'Serif quote with author' },
  { id: 'follow', label: 'Follow call', note: 'Pill button that bounces' },
  { id: 'countdown', label: 'Countdown', note: '3 · 2 · 1' }
]

export function addTemplate(id: string): void {
  const g = uid('grp')
  const at = S().playhead
  addClips((track) => {
    const tt = (): string => track('text', 3)
    const text = (content: string, st: Partial<TextStyle>, patch: Partial<Clip>, start = at, dur = 3, trackId?: string): Clip => {
      const c = newTextClip(content, trackId ?? tt(), start, dur)
      c.text = { content, style: { ...DEFAULT_TEXT_STYLE, ...st } }
      return { ...c, groupId: g, ...patch }
    }
    const shape = (spec: ShapeSpec, patch: Partial<Clip>): Clip => ({ ...newShapeClip(spec, track('video', 3), at, 3), groupId: g, ...patch })
    switch (id) {
      case 'lower-third':
        return [
          shape({ type: 'rect', width: 640, height: 150, fill: '#0d0f14', stroke: null, strokeWidth: 0, radius: 18 }, { transform: { x: -0.08, y: 0.3, scale: 1, rotation: 0 }, animIn: { type: 'slide-right', duration: 0.45 }, animOut: { type: 'fade', duration: 0.3 } }),
          text('Your Name', { size: 58, color: '#ffffff', strokeWidth: 0 }, { transform: { x: -0.08, y: 0.285, scale: 1, rotation: 0 }, animIn: { type: 'slide-right', duration: 0.5 }, animOut: { type: 'fade', duration: 0.3 } }),
          text('Title or handle', { size: 34, bold: false, color: '#9aa3b2', strokeWidth: 0 }, { transform: { x: -0.08, y: 0.32, scale: 1, rotation: 0 }, animIn: { type: 'slide-right', duration: 0.6 }, animOut: { type: 'fade', duration: 0.3 } })
        ]
      case 'big-title':
        return [text('BIG TITLE', { size: 150, font: 'Montserrat', strokeWidth: 6, shadow: true }, { transform: { x: 0, y: -0.05, scale: 1, rotation: 0 }, animIn: { type: 'pop', duration: 0.45 }, animOut: { type: 'zoom', duration: 0.3 } })]
      case 'chapter':
        return [
          text('PART 1', { size: 44, background: '#ffd400', color: '#000000', strokeWidth: 0, letterSpacing: 4 }, { transform: { x: 0, y: -0.09, scale: 1, rotation: 0 }, animIn: { type: 'slide-up', duration: 0.4 } }),
          text('The heading', { size: 96, strokeWidth: 0, shadow: true }, { transform: { x: 0, y: -0.02, scale: 1, rotation: 0 }, animIn: { type: 'slide-up', duration: 0.55 }, animOut: { type: 'fade', duration: 0.3 } })
        ]
      case 'quote':
        return [
          shape({ type: 'rect', width: 900, height: 560, fill: '#f4efe6', stroke: null, strokeWidth: 0, radius: 36 }, { transform: { x: 0, y: 0, scale: 1, rotation: 0 }, animIn: { type: 'fade', duration: 0.4 } }),
          text('“Your quote goes\nright here.”', { size: 74, font: 'Georgia', italic: true, bold: false, color: '#1a1a1a', strokeWidth: 0, lineHeight: 1.25 }, { transform: { x: 0, y: -0.02, scale: 1, rotation: 0 }, animIn: { type: 'fade', duration: 0.6 } }),
          text('— Name', { size: 40, color: '#6b6357', bold: false, strokeWidth: 0 }, { transform: { x: 0, y: 0.1, scale: 1, rotation: 0 }, animIn: { type: 'fade', duration: 0.8 } })
        ]
      case 'follow': {
        return [
          shape({ type: 'rect', width: 620, height: 140, fill: '#ff2d55', stroke: null, strokeWidth: 0, radius: 70 }, { transform: { x: 0, y: 0.32, scale: 1, rotation: 0 }, animIn: { type: 'bounce', duration: 0.6 } }),
          text('Follow for more', { size: 62, strokeWidth: 0 }, { transform: { x: 0, y: 0.32, scale: 1, rotation: 0 }, animIn: { type: 'bounce', duration: 0.6 } })
        ]
      }
      case 'countdown': {
        const tr = tt()
        return ['3', '2', '1'].map((n, i) => text(n, { size: 320, font: 'Montserrat', strokeWidth: 8 }, { transform: { x: 0, y: 0, scale: 1, rotation: 0 }, animIn: { type: 'pop', duration: 0.3 }, animOut: { type: 'fade', duration: 0.2 } }, at + i, 1, tr))
      }
    }
    return []
  }, 'Add template')
}

// ---------- colour ----------

export function applyLook(look: Look, ids = S().selection): void {
  const p = S().project
  const targets = ids.length ? ids : p.clips.filter((c) => c.kind === 'media' && findAsset(p, c.assetId)?.kind !== 'audio').map((c) => c.id)
  S().commit((q) => ({ ...q, clips: q.clips.map((c) => (targets.includes(c.id) && (c.kind === 'media' || c.kind === 'adjustment') ? { ...c, filters: { ...look.filters }, grade: structuredClone(look.grade) } : c)) }), { label: `Look: ${look.name}` })
}

const SAVED_LOOKS = 'vanta.looks'
export function savedLooks(): Look[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED_LOOKS) ?? '[]') as Look[]
  } catch {
    return []
  }
}
export function saveLook(name: string, c: Clip): void {
  const list = savedLooks().filter((l) => l.name !== name)
  list.push({ name, filters: { ...c.filters }, grade: structuredClone(c.grade ?? defaultGrade()) })
  localStorage.setItem(SAVED_LOOKS, JSON.stringify(list))
}
export function deleteLook(name: string): void {
  localStorage.setItem(SAVED_LOOKS, JSON.stringify(savedLooks().filter((l) => l.name !== name)))
}

const SAVED_STYLES = 'vanta.textStyles'
export function savedStyles(): { name: string; style: TextStyle }[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED_STYLES) ?? '[]')
  } catch {
    return []
  }
}
export function saveStyle(name: string, style: TextStyle): void {
  const list = savedStyles().filter((s) => s.name !== name)
  list.push({ name, style })
  localStorage.setItem(SAVED_STYLES, JSON.stringify(list))
}
export function deleteStyle(name: string): void {
  localStorage.setItem(SAVED_STYLES, JSON.stringify(savedStyles().filter((s) => s.name !== name)))
}

/** Mean and spread of each colour channel of a JPEG frame (0..1). */
async function frameStats(asset: Asset, t: number): Promise<{ mean: number[]; std: number[] } | null> {
  const [jpg] = await window.vanta.grabFrames(asset, [t], 160)
  if (!jpg) return null
  const bmp = await createImageBitmap(new Blob([jpg as BlobPart], { type: 'image/jpeg' }))
  const cv = new OffscreenCanvas(bmp.width, bmp.height)
  const ctx = cv.getContext('2d')!
  ctx.drawImage(bmp, 0, 0)
  const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data
  const sum = [0, 0, 0]
  const sq = [0, 0, 0]
  const n = d.length / 4
  for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) {
    const v = d[i + c] / 255
    sum[c] += v
    sq[c] += v * v
  }
  const mean = sum.map((s) => s / n)
  return { mean, std: sq.map((s, c) => Math.sqrt(Math.max(1e-6, s / n - mean[c] ** 2))) }
}

/** Match the selected clips' colour to a reference clip (per-channel mean and contrast). */
export async function matchColor(refId: string): Promise<void> {
  const p = S().project
  const ref = p.clips.find((c) => c.id === refId)
  const ra = ref && findAsset(p, ref.assetId)
  if (!ref || !ra) return
  const rs = await frameStats(ra, (ref.in + ref.out) / 2)
  if (!rs) return S().notify('Could not read the reference clip.', 'error')
  const targets = selectedClips().filter((c) => c.id !== refId && c.kind === 'media')
  const updates = new Map<string, ColorGrade['match']>()
  for (const c of targets) {
    const a = findAsset(p, c.assetId)
    if (!a || a.kind === 'audio') continue
    const ts = await frameStats(a, (c.in + c.out) / 2)
    if (!ts) continue
    const ch = (i: number): [number, number] => {
      const gain = Math.max(0.5, Math.min(2, rs.std[i] / ts.std[i]))
      return [Math.round(gain * 1000) / 1000, Math.round((rs.mean[i] - gain * ts.mean[i]) * 1000) / 1000]
    }
    updates.set(c.id, { r: ch(0), g: ch(1), b: ch(2) })
  }
  if (!updates.size) return S().notify('Select the clips to match first, then pick the reference.', 'error')
  S().commit((q) => ({ ...q, clips: q.clips.map((c) => (updates.has(c.id) ? { ...c, grade: { ...(c.grade ?? defaultGrade()), match: updates.get(c.id) } } : c)) }), { label: 'Match colour' })
  S().notify(`Matched ${updates.size} clip${updates.size === 1 ? '' : 's'} to the reference.`)
}

// ---------- playhead trims and navigation ----------

/** Trim the selected clips (or the clip under the playhead on the main track) so they start or end at the playhead. */
export function trimToPlayhead(side: 'start' | 'end'): void {
  const t = S().playhead
  const p = S().project
  let targets = selectedClips().filter((c) => t > c.start + FRAME && t < clipEnd(c) - FRAME)
  if (!targets.length) {
    const main = [...p.tracks].reverse().find((x) => x.kind === 'video')
    targets = p.clips.filter((c) => c.trackId === main?.id && t > c.start + FRAME && t < clipEnd(c) - FRAME)
  }
  if (!targets.length) return
  S().commit((q) => {
    let r = q
    for (const c of targets) {
      const [a, b] = sliceAt(c, t)
      const keep = side === 'start' ? b : a
      const removed = clipDuration(side === 'start' ? a : b)
      r = { ...r, clips: r.clips.map((x) => (x.id === c.id ? keep : x)) }
      // Close the gap on the same track, like most editors' Q/W.
      if (side === 'start') r = rippleTrack({ ...r, clips: r.clips.map((x) => (x.id === c.id ? { ...x, start: c.start } : x)) }, c.trackId, t, -removed, [c.id])
      else r = rippleTrack(r, c.trackId, clipEnd(c), -removed, [c.id])
    }
    return r
  }, { label: side === 'start' ? 'Trim start' : 'Trim end' })
  if (side === 'start') S().setPlayhead(targets[0].start)
}

function sliceAt(c: Clip, t: number): [Clip, Clip] {
  const q = splitAt({ ...S().project, clips: [c] }, t, [c.id])
  const parts = q.clips.sort((x, y) => x.start - y.start)
  return [{ ...parts[0], id: c.id }, { ...parts[1], id: c.id }]
}

/** Jump to the previous / next clip edge on any track. */
export function jumpCut(dir: -1 | 1): void {
  const p = S().project
  const t = S().playhead
  const edges = [...new Set(p.clips.flatMap((c) => [c.start, clipEnd(c)]))].sort((a, b) => a - b)
  const next = dir > 0 ? edges.find((e) => e > t + 1e-3) : [...edges].reverse().find((e) => e < t - 1e-3)
  if (next !== undefined) S().setPlayhead(next)
}

/** Keyframe position, scale and rotation of the selected clip at the playhead. */
export function keyTransform(): void {
  const c = selectedClips()[0]
  if (!c) return
  S().updateClip(c.id, (x) => {
    const t = localTime(x)
    const keys = { ...x.keyframes }
    for (const prop of ['x', 'y', 'scale', 'rotation'] as AnimProp[]) keys[prop] = setKey(keys[prop], t, valueAt(x, prop, t))
    return { keyframes: keys }
  })
  S().notify('Keyframes added at the playhead.')
}
