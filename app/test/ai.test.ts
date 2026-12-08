import { describe, expect, it } from 'vitest'
import { parseCommand, parseTime } from '@shared/command'
import { findHighlights } from '@shared/highlights'
import { validateOps } from '@shared/ops'
import type { TimelineWord } from '@shared/timeline'

const ctx = { duration: 60, playhead: 12 }
const P = (s: string) => parseCommand(s, ctx)

describe('command parser', () => {
  it('parses times', () => {
    expect(parseTime('1:30')).toBe(90)
    expect(parseTime('2.5s')).toBe(2.5)
    expect(parseTime('three seconds')).toBe(3)
    expect(parseTime('2 min')).toBe(120)
  })
  it('cuts spans', () => {
    expect(P('cut the first 3 seconds')).toEqual([{ op: 'cut', start: 0, end: 3 }])
    expect(P('remove the last 5s')).toEqual([{ op: 'cut', start: 55, end: 60 }])
    expect(P('delete from 0:10 to 0:15')).toEqual([{ op: 'cut', start: 10, end: 15 }])
    expect(P('trim 4-6s')).toEqual([{ op: 'cut', start: 4, end: 6 }])
  })
  it('handles AI actions and formats', () => {
    expect(P('remove the pauses')).toEqual([{ op: 'remove_silences' }])
    expect(P('cut out all the ums')).toEqual([{ op: 'remove_fillers' }])
    expect(P('make it vertical for TikTok')).toEqual([{ op: 'set_aspect', aspect: '9:16' }, { op: 'reframe', enabled: true }])
    expect(P('add karaoke captions')).toEqual([{ op: 'transcribe' }, { op: 'captions', enabled: true, preset: 'karaoke' }])
    expect(P('find the best 15 seconds')).toEqual([{ op: 'find_highlights', seconds: 15 }])
    expect(P('turn captions off')).toEqual([{ op: 'captions', enabled: false }])
  })
  it('handles speed, volume, fades, text, colour', () => {
    expect(P('speed up 2x')).toEqual([{ op: 'set_speed', start: 0, end: 60, speed: 2 }])
    expect(P('slow motion from 10 to 12 seconds')).toEqual([{ op: 'set_speed', start: 10, end: 12, speed: 0.5 }])
    expect(P('music at 30%')).toBeNull()
    expect(P('set music volume to 30%')).toEqual([{ op: 'set_volume', target: 'music', volume: 0.3 }])
    expect(P('mute the music')).toEqual([{ op: 'set_volume', target: 'music', volume: 0 }])
    expect(P('fade out 2 seconds')).toEqual([{ op: 'fade', where: 'out', seconds: 2 }])
    expect(P('add text "Wait for it" at the top')).toEqual([{ op: 'add_text', text: 'Wait for it', start: 0, end: 3, position: 'top' }])
    expect(P('make it black and white')).toEqual([{ op: 'color', saturation: 0 }])
    expect(P('split here')).toEqual([{ op: 'split', time: 12 }])
    expect(P('keep only the first 30 seconds')).toEqual([{ op: 'keep_only', ranges: [{ start: 0, end: 30 }] }])
  })
  it('chains clauses and gives up on unknowns', () => {
    expect(P('cut the first 2 seconds and add captions')).toEqual([{ op: 'cut', start: 0, end: 2 }, { op: 'transcribe' }, { op: 'captions', enabled: true }])
    expect(P('what do you think of my video?')).toBeNull()
  })
})

describe('op validation', () => {
  it('drops malformed ops', () => {
    expect(validateOps([{ op: 'cut', start: 1, end: 2 }, { op: 'cut', start: 'x' }, { op: 'nope' }, { op: 'set_aspect', aspect: '9:16' }, 5])).toEqual([
      { op: 'cut', start: 1, end: 2 },
      { op: 'set_aspect', aspect: '9:16' }
    ])
    expect(validateOps('junk')).toEqual([])
  })
})

describe('highlights', () => {
  it('prefers hooky, lively sentences of the right length', () => {
    const text = [
      'So um today I went to the store.', 'It was fine.', 'Nothing much happened there really.',
      "Here's the secret nobody tells you about saving money.", 'You need to stop paying 30% interest.', 'That one change saved me $5000!',
      'Anyway that was my day.', 'Bye.'
    ]
    const words: TimelineWord[] = []
    let t = 0
    for (const s of text) {
      for (const w of s.split(' ')) {
        words.push({ text: w, start: t, end: t + 0.3, tStart: t, tEnd: t + 0.3, clipId: 'c', assetId: 'a', index: words.length, filler: w === 'um' })
        t += 0.35
      }
      t += 0.5
    }
    const h = findHighlights(words, { seconds: 8 })
    expect(h.length).toBeGreaterThan(0)
    expect(h[0].title.startsWith("Here's the secret")).toBe(true)
    expect(h[0].reasons).toContain('strong opening line')
  })
})

describe('highlights on one long sentence', () => {
  it('splits long sentences so short targets still work', () => {
    const s = 'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
    const words: TimelineWord[] = s.split(' ').map((w, i) => ({ text: w, start: i * 0.45, end: i * 0.45 + 0.4, tStart: i * 0.45, tEnd: i * 0.45 + 0.4, clipId: 'c', assetId: 'a', index: i }))
    const h = findHighlights(words, { seconds: 6 })
    expect(h.length).toBeGreaterThan(0)
    expect(h[0].end - h[0].start).toBeLessThanOrEqual(6 * 1.35 + 0.01)
  })
})

describe('phrase cuts and zoom', () => {
  const words = 'And so my fellow Americans ask not what your country can do for you, ask what you can do'.split(' ').map((w, i) => ({ text: w, tStart: i, tEnd: i + 0.8 }))
  const c = { duration: 30, playhead: 0, words }
  it('cuts by what is said', () => {
    expect(parseCommand('get rid of the part where he says what your country can do for you', c)).toEqual([{ op: 'cut', start: 7, end: 13.8 }])
    expect(parseCommand('cut where they say "fellow americans"', c)).toEqual([{ op: 'cut', start: 3, end: 4.8 }])
  })
  it('zooms and warms', () => {
    expect(parseCommand('zoom in 120%', c)).toEqual([{ op: 'zoom', scale: 1.2 }])
    expect(parseCommand('warmer', c)).toEqual([{ op: 'color', saturation: 1.15, brightness: 0.04 }])
    expect(parseCommand('lose the um and make it square', c)).toEqual([{ op: 'remove_fillers' }, { op: 'set_aspect', aspect: '1:1' }])
  })
})

describe('looks and shortening', () => {
  it('maps creative looks and "shorter, keep the best"', () => {
    expect(P('give it a moody film look')).toEqual([{ op: 'color', contrast: 1.25, saturation: 0.75, brightness: -0.05 }])
    expect(P('make it shorter, like 15 seconds, keep the best part')).toEqual([{ op: 'find_highlights', seconds: 15 }])
  })
})
