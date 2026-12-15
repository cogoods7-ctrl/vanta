import { describe, expect, it } from 'vitest'
import { type Asset, clipEnd, createProject, newMediaClip, newTextClip } from '@shared/model'
import { addPunchIns, clearPunchIns, cutToBeat, punchPoints, snapCutsToBeats, timelineBeats } from '@shared/autoedit'
import { emojiFor, emphasisIndices, keywordKind, pickEmoji } from '@shared/emphasis'
import { captionFrames, buildAss } from '@shared/captions'
import { DEFAULT_CAPTIONS } from '@shared/model'
import { timelineWords, type TimelineWord } from '@shared/timeline'

const words = (list: [number, number, string][]): TimelineWord[] =>
  list.map(([s, e, text], index) => ({ start: s, end: e, tStart: s, tEnd: e, text, clipId: 'c', assetId: 'a', index }))

const video = (id: string, duration: number): Asset => ({
  id, path: `/${id}.mp4`, name: id, kind: 'video', duration, width: 1920, height: 1080, fps: 30, hasAudio: true, size: 1
})

describe('emphasis', () => {
  it('flags numbers and strong words, skips filler', () => {
    expect(keywordKind('$500')).toBe('number')
    expect(keywordKind('never')).toBe('strong')
    expect(keywordKind('the')).toBeNull()
    expect(keywordKind('photography')).toBe('content')
    const w = words([[0, 1, 'I'], [1, 2, 'made'], [2, 3, '$500'], [3, 4, 'with'], [4, 5, 'this'], [5, 6, 'trick.']])
    const e = emphasisIndices(w)
    expect(e.has(2)).toBe(true)
    expect(e.has(5)).toBe(true)
    expect(e.has(0)).toBe(false)
  })

  it('colours key words in captions and the export', () => {
    const p = createProject()
    const a: Asset = { ...video('a', 5), transcript: { language: 'en', model: 't', words: [{ start: 0, end: 0.5, text: 'Save' }, { start: 0.5, end: 1, text: '90%' }, { start: 1, end: 1.5, text: 'today.' }] } }
    p.assets.push(a)
    p.clips.push(newMediaClip(a, 'video-1', 0))
    p.captions = { ...DEFAULT_CAPTIONS, enabled: true, preset: 'clean', emphasis: true, emphasisColor: '#00ff00' }
    const f = captionFrames(timelineWords(p), p.captions)
    expect(f[0].words.find((w) => w.text === '90%')?.color).toBe('#00ff00')
    expect(buildAss(p)).toContain('&H0000FF00}90%')
  })

  it('matches emoji and spaces them out', () => {
    expect(emojiFor('money')).toBe('💰')
    expect(emojiFor('Coffee,')).toBe('☕')
    expect(emojiFor('table')).toBeNull()
    const w = words([[0, 0.4, 'money'], [0.5, 1, 'money'], [5, 5.5, 'coffee'], [5.6, 6, 'gym']])
    const picks = pickEmoji(w, 3)
    expect(picks.map((x) => x.emoji)).toEqual(['💰', '☕'])
  })
})

describe('punch-ins', () => {
  const w = words([
    [0.2, 0.6, 'Hi.'], [3.0, 3.4, 'This'], [3.5, 4.0, 'works.'], [4.1, 4.5, 'Fast.'], [7.0, 7.4, 'Try'], [7.5, 8.0, 'it.']
  ])

  it('picks sentence starts at least minGap apart', () => {
    expect(punchPoints(w, 2.5)).toEqual([0.2, 3.0, 7.0])
  })

  it('adds alternating hold keyframes to main-track clips and clears them', () => {
    const p = createProject()
    const a = video('a', 10)
    p.assets.push(a)
    p.clips.push(newMediaClip(a, 'video-1', 0), newTextClip('t', 'text-1', 0))
    const r = addPunchIns(p, w, { amount: 1.2, style: 'cut', minGap: 2.5 })
    const keys = r.project.clips[0].keyframes!.scale!
    expect(keys.map((k) => k.v)).toEqual([1, 1.2, 1])
    expect(keys.every((k) => k.ease === 'hold')).toBe(true)
    expect(r.project.clips[1].keyframes).toBeUndefined()
    expect(clearPunchIns(r.project).clips[0].keyframes?.scale).toBeUndefined()
  })
})

describe('beat sync', () => {
  function montage() {
    const p = createProject()
    const v = video('v', 20)
    const m: Asset = { ...video('m', 30), kind: 'audio', width: 0, height: 0, beats: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6] }
    p.assets.push(v, m)
    const c1 = { ...newMediaClip(v, 'video-1', 0), in: 0, out: 1.8 }
    const c2 = { ...newMediaClip(v, 'video-1', 1.8), in: 5, out: 7.3 }
    const c3 = { ...newMediaClip(v, 'video-1', 4.1), in: 10, out: 12 }
    const title = newTextClip('Title', 'text-1', 4.1, 1)
    p.clips.push(c1, c2, c3, title, { ...newMediaClip(m, 'audio-1', 0), out: 6 })
    return p
  }

  it('maps music beats to the timeline', () => {
    expect(timelineBeats(montage()).slice(0, 3)).toEqual([0, 0.5, 1])
  })

  it('snaps cuts onto beats and ripples overlays but not music', () => {
    const p = montage()
    const r = snapCutsToBeats(p, timelineBeats(p))
    const main = r.project.clips.filter((c) => c.trackId === 'video-1').sort((a, b) => a.start - b.start)
    expect(clipEnd(main[0])).toBeCloseTo(2)
    expect(clipEnd(main[1])).toBeCloseTo(4.5)
    expect(main[2].start).toBeCloseTo(4.5)
    expect(r.moved).toBe(2)
    expect(r.project.clips.find((c) => c.kind === 'text')!.start).toBeCloseTo(4.5)
    expect(r.project.clips.find((c) => c.trackId === 'audio-1')!.start).toBe(0)
  })

  it('lays clips out on every other beat', () => {
    const p = montage()
    const r = cutToBeat(p, timelineBeats(p), 2)
    const main = r.project.clips.filter((c) => c.trackId === 'video-1').sort((a, b) => a.start - b.start)
    expect(main.map((c) => [c.start, clipEnd(c)])).toEqual([[0, 1], [1, 2], [2, 3]])
  })
})

import { hashtags, parseCopy, reelPath } from '@shared/writer'

describe('post copy', () => {
  it('builds hashtags from repeated meaningful words', () => {
    const w = words([[0, 1, 'Sourdough'], [1, 2, 'bread'], [2, 3, 'is'], [3, 4, 'sourdough'], [4, 5, 'baking'], [5, 6, 'magic.']])
    const tags = hashtags(w, 5)
    expect(tags[0]).toBe('#sourdough')
    expect(tags).toContain('#reels')
  })

  it('parses model output tolerantly', () => {
    const c = parseCopy('TITLE: "Bread in 3 steps"\nHOOK 1: Stop buying bread\nHook 2 - You need this\nCAPTION: Easy loaf.\nHASHTAGS: #bread #Baking sourdough')
    expect(c.title).toBe('Bread in 3 steps')
    expect(c.hooks).toEqual(['Stop buying bread', 'You need this'])
    expect(c.hashtags).toEqual(['#bread', '#baking', '#sourdough'])
  })

  it('names reel files', () => {
    expect(reelPath('/x/My - reel 1.mp4', 3)).toBe('/x/My - reel 3.mp4')
    expect(reelPath('/x/clip.mp4', 2)).toBe('/x/clip 2.mp4')
  })
})

import { parseCommand } from '@shared/command'

describe('chat commands for auto edits', () => {
  const ctx = { duration: 30, playhead: 0, words: [] }
  it('understands the new actions', () => {
    expect(parseCommand('add punch-in zooms', ctx)).toEqual([{ op: 'punch_ins' }])
    expect(parseCommand('zoom in 120%', ctx)?.[0].op).toBe('zoom')
    expect(parseCommand('add some emoji', ctx)).toEqual([{ op: 'auto_emoji' }])
    expect(parseCommand('cut it to the beat', ctx)).toEqual([{ op: 'beat_sync' }])
    expect(parseCommand('translate the captions to english', ctx)).toEqual([{ op: 'translate' }])
  })
})

import { applyNest, nestRange, unnest } from '@shared/nest'

describe('nesting', () => {
  it('replaces clips with one and restores them after a move and trim', () => {
    const p = createProject()
    const a = video('a', 10)
    p.assets.push(a)
    const c1 = { ...newMediaClip(a, 'video-1', 2), out: 3 }
    const c2 = newTextClip('Hi', 'text-1', 4, 2)
    p.clips.push(c1, c2)
    expect(nestRange([c1, c2])).toEqual([2, 6])
    const rendered = { ...newMediaClip({ ...a, id: 'n', duration: 4 }, 'video-1', 0), out: 4 }
    let q = applyNest(p, [c1.id, c2.id], rendered)
    expect(q.clips.length).toBe(1)
    expect(q.clips[0].start).toBe(2)
    // Move the nest to 10s and trim its first second.
    q = { ...q, clips: [{ ...q.clips[0], start: 11, in: 1 }] }
    const r = unnest(q, q.clips[0].id)
    const back = r.clips.sort((x, y) => x.start - y.start)
    expect(back.map((c) => [c.start, clipEnd(c)])).toEqual([[11, 13], [12, 14]])
    expect(back[0].in).toBe(1)
  })
})

import { layerState } from '@shared/anim'

describe('follow a face', () => {
  it('moves the overlay with the tracked face, keeping its offset', () => {
    const p = createProject('f', '16:9')
    const a: Asset = { ...video('a', 10), faceTrack: { samples: [{ t: 0, cx: 0.25, cy: 0.5 }, { t: 10, cx: 0.75, cy: 0.5 }] } }
    p.assets.push(a)
    const v = newMediaClip(a, 'video-1', 0)
    const txt = newTextClip('Hi', 'text-1', 0, 10)
    txt.follow = { clipId: v.id, dx: 0, dy: -0.1 }
    p.clips.push(v, txt)
    const at = (t: number) => {
      const s = layerState(p, txt, { w: 100, h: 50 }, t)
      return (s.rect.x + s.rect.w / 2) / p.settings.width
    }
    expect(at(0)).toBeCloseTo(0.25, 2)
    expect(at(10 - 1e-6)).toBeCloseTo(0.75, 2)
  })
})
