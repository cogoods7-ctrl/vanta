import { describe, expect, it } from 'vitest'
import { createProject, newMediaClip, newTextClip, projectDuration, type Asset } from '@shared/model'
import { invertRanges, keepRanges, markFillers, mergeRanges, removeRanges, silenceRanges, splitAt, timelineWords } from '@shared/timeline'
import { captionFrames } from '@shared/captions'

const asset: Asset = {
  id: 'a1', path: '/x.mp4', name: 'x', kind: 'video', duration: 10, width: 1920, height: 1080, fps: 30, hasAudio: true, size: 1,
  transcript: { language: 'en', model: 't', words: [
    { start: 0.5, end: 0.9, text: 'Hello' }, { start: 1.0, end: 1.3, text: 'um' }, { start: 1.4, end: 2.0, text: 'world.' },
    { start: 5.0, end: 5.4, text: 'Second' }, { start: 5.5, end: 6.0, text: 'part' }
  ] }
}

function proj() {
  const p = createProject()
  p.assets.push(asset)
  p.clips.push(newMediaClip(asset, 'video-1', 0))
  return p
}

describe('ranges', () => {
  it('merges and inverts', () => {
    expect(mergeRanges([[3, 4], [0, 1], [0.5, 2]])).toEqual([[0, 2], [3, 4]])
    expect(invertRanges([[1, 2], [5, 6]], 8)).toEqual([[0, 1], [2, 5], [6, 8]])
  })
})

describe('timeline ops', () => {
  it('splits at time', () => {
    const p = splitAt(proj(), 4)
    expect(p.clips).toHaveLength(2)
    expect(p.clips[1].in).toBeCloseTo(4)
    expect(p.clips[1].start).toBeCloseTo(4)
  })
  it('removes ranges with ripple', () => {
    const p = removeRanges(proj(), [[2, 3], [6, 8]])
    expect(p.clips.map((c) => [c.start, c.in, c.out])).toEqual([[0, 0, 2], [2, 3, 6], [5, 8, 10]])
    expect(projectDuration(p)).toBeCloseTo(7)
  })
  it('respects speed when cutting', () => {
    const p0 = proj(); p0.clips[0].speed = 2 // timeline length 5
    const p = removeRanges(p0, [[1, 2]])
    expect(p.clips[1].in).toBeCloseTo(4)
    expect(p.clips[1].start).toBeCloseTo(1)
    expect(projectDuration(p)).toBeCloseTo(4)
  })
  it('keeps ranges in order', () => {
    const p = keepRanges(proj(), [[1, 2], [5, 6]], 10)
    expect(projectDuration(p)).toBeCloseTo(2)
    const t = newTextClip('hi', 'text-1', 5.5, 1)
    const p2 = removeRanges({ ...proj(), clips: [...proj().clips, t] }, [[0, 5]])
    expect(p2.clips.find((c) => c.kind === 'text')!.start).toBeCloseTo(0.5)
  })
  it('maps transcript words to the timeline after cuts', () => {
    const p = removeRanges(proj(), [[2.5, 4.5]])
    const w = timelineWords(p)
    expect(w.map((x) => x.text)).toEqual(['Hello', 'um', 'world.', 'Second', 'part'])
    expect(w[3].tStart).toBeCloseTo(3)
  })
  it('flags fillers and groups captions', () => {
    const words = markFillers(asset.transcript!.words)
    expect(words.filter((w) => w.filler).map((w) => w.text)).toEqual(['um'])
    const p = proj(); p.assets[0] = { ...asset, transcript: { ...asset.transcript!, words } }
    const frames = captionFrames(timelineWords(p), { ...p.captions, enabled: true })
    expect(frames[0].words.map((w) => w.text)).toEqual(['HELLO', 'WORLD.'])
    expect(frames.some((f) => f.words.some((w) => w.text === 'SECOND'))).toBe(true)
  })
})

describe('silence removal', () => {
  it('maps source silences through trims and speed, with padding', () => {
    const p = proj()
    p.clips[0] = { ...p.clips[0], start: 1, in: 2, out: 10, speed: 2 } // source 2..10 → timeline 1..5
    const sil = new Map<string, [number, number][]>([['a1', [[0, 3], [4, 6], [6.1, 6.3], [9, 12]]]])
    const r = silenceRanges(p, sil, { minDuration: 0.4, padding: 0.1 })
    // [0,3]→clipped to [2,3] at clip start: no left pad → [1, 1.5-0.1]
    // [4,6]→[2,3] padded → [2.1, 2.9]; [6.1,6.3] too short; [9,12]→[9,10] at clip end → [4.5+0.1, 5]
    expect(r.map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)])).toEqual([[1, 1.4], [2.1, 2.9], [4.6, 5]])
  })
  it('ignores muted clips', () => {
    const p = proj()
    p.clips[0] = { ...p.clips[0], muted: true }
    expect(silenceRanges(p, new Map([['a1', [[1, 3]]]]), { minDuration: 0.3, padding: 0 })).toEqual([])
  })
})

import { toSrt, toVtt } from '../src/shared/captions'
describe('subtitle files', () => {
  it('writes SRT and VTT cues', () => {
    const cues = [{ start: 0.5, end: 1.25, text: 'Hello there' }, { start: 61, end: 3725.5, text: 'Later' }]
    expect(toSrt(cues)).toBe('1\n00:00:00,500 --> 00:00:01,250\nHello there\n\n2\n00:01:01,000 --> 01:02:05,500\nLater\n')
    expect(toVtt(cues).startsWith('WEBVTT\n\n00:00:00.500 --> 00:00:01.250\nHello there\n')).toBe(true)
  })
})
