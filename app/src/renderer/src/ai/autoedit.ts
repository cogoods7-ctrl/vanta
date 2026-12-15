// One-click automatic edits: punch-in zooms, emoji pops and beat sync (logic in shared/autoedit.ts).
import { type PunchInOptions, addPunchIns, clearPunchIns, cutToBeat, snapCutsToBeats, timelineBeats } from '@shared/autoedit'
import { pickEmoji } from '@shared/emphasis'
import { DEFAULT_TEXT_STYLE, type Project, newTextClip, uid } from '@shared/model'
import { timelineWords } from '@shared/timeline'
import { useStore } from '../store'
import { detectBeats } from './beats'
import { transcribeProject } from './transcribe'

const S = useStore.getState

async function ensureWords(): Promise<void> {
  if (!timelineWords(S().project).length) await transcribeProject()
  if (!timelineWords(S().project).length) throw new Error('No speech found to work from')
}

export async function punchIns(o: PunchInOptions): Promise<number> {
  await ensureWords()
  let count = 0
  S().commit((p) => {
    const r = addPunchIns(p, timelineWords(p), o)
    count = r.count
    return r.project
  }, { label: 'Punch-in zooms' })
  S().notify(count ? `Added ${count} punch-in zoom${count > 1 ? 's' : ''}` : 'No good spots for zooms found')
  return count
}

export function removePunchIns(): void {
  S().commit(clearPunchIns, { label: 'Remove punch-ins' })
  S().notify('Removed punch-in zooms')
}

const EMOJI_TRACK = 'Emoji'

/** Emoji pop above the captions on words that match, on their own track (replaced on re-run). */
export async function autoEmoji(): Promise<number> {
  await ensureWords()
  const p = S().project
  const picks = pickEmoji(timelineWords(p))
  if (!picks.length) {
    S().notify('No words with a matching emoji')
    return 0
  }
  S().commit((q): Project => {
    let track = q.tracks.find((t) => t.kind === 'text' && t.name === EMOJI_TRACK)
    const tracks = [...q.tracks]
    if (!track) {
      track = { id: uid('track'), kind: 'text', name: EMOJI_TRACK, muted: false, hidden: false, locked: false }
      tracks.unshift(track)
    }
    const y = Math.max(-0.45, q.captions.position - 0.5 - 0.13)
    const clips = picks.map((e) => {
      const c = newTextClip(e.emoji, track!.id, e.t, Math.max(1, Math.min(1.6, e.end - e.t + 0.9)))
      c.text = { content: e.emoji, style: { ...DEFAULT_TEXT_STYLE, size: 170, strokeWidth: 0, bold: false } }
      c.transform = { x: 0, y, scale: 1, rotation: 0 }
      c.animIn = { type: 'pop', duration: 0.3 }
      c.animOut = { type: 'fade', duration: 0.2 }
      c.label = `${e.emoji} ${e.word}`
      return c
    })
    return { ...q, tracks, clips: [...q.clips.filter((c) => c.trackId !== track!.id), ...clips] }
  }, { label: 'Auto emoji' })
  S().notify(`Added ${picks.length} emoji`)
  return picks.length
}

/** Beats of the music on the timeline, detecting them first where needed. */
async function beatsNow(): Promise<number[]> {
  const p = S().project
  const audioTracks = new Set(p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id))
  const music = p.assets.filter((a) => a.hasAudio && !a.beats?.length && p.clips.some((c) => c.assetId === a.id && audioTracks.has(c.trackId)))
  for (const a of music) {
    S().notify(`Finding the beat in ${a.name}…`)
    const r = await detectBeats(a)
    S().patchAsset(a.id, { beats: r.beats, bpm: r.bpm })
  }
  const beats = timelineBeats(S().project)
  if (beats.length < 2) throw new Error('Add music to an audio track first')
  return beats
}

export async function snapToBeats(): Promise<number> {
  const beats = await beatsNow()
  let moved = 0
  S().commit((p) => {
    const r = snapCutsToBeats(p, beats)
    moved = r.moved
    return r.project
  }, { label: 'Snap cuts to beats' })
  S().notify(moved ? `Moved ${moved} cut${moved > 1 ? 's' : ''} onto the beat` : 'Cuts are already on the beat')
  return moved
}

export async function montageToBeat(every: number): Promise<number> {
  const beats = await beatsNow()
  let count = 0
  S().commit((p) => {
    const r = cutToBeat(p, beats, every)
    count = r.count
    return r.project
  }, { label: 'Cut to the beat' })
  S().notify(count ? `Cut ${count} clips to the beat` : 'Put some clips on the main track first')
  return count
}
