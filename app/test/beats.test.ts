import { describe, expect, it } from 'vitest'
import { detectBeatsPcm } from '../src/renderer/src/ai/beats'

/** Kick-like clicks at a fixed tempo over quiet noise, 16 kHz. */
function clicks(bpm: number, seconds: number, offset = 0.2): Float32Array {
  const sr = 16000
  const pcm = new Float32Array(sr * seconds)
  let seed = 1
  for (let i = 0; i < pcm.length; i++) {
    seed = (seed * 16807) % 2147483647
    pcm[i] = ((seed / 2147483647) * 2 - 1) * 0.01
  }
  for (let t = offset; t < seconds; t += 60 / bpm) {
    const s = Math.round(t * sr)
    for (let i = 0; i < 1600 && s + i < pcm.length; i++) pcm[s + i] += Math.sin((2 * Math.PI * 60 * i) / sr) * Math.exp(-i / 300) * 0.8
  }
  return pcm
}

describe('beat detection', () => {
  for (const bpm of [96, 120, 128, 140]) {
    it(`finds ${bpm} BPM`, () => {
      const { bpm: found, beats } = detectBeatsPcm(clicks(bpm, 20))
      // Accept the tempo or its double/half (common for beat trackers), within 3%.
      const ratios = [found / bpm, (found * 2) / bpm, found / (bpm * 2)]
      expect(ratios.some((r) => Math.abs(r - 1) < 0.03)).toBe(true)
      // Beats land near the clicks.
      const period = 60 / bpm
      const near = beats.filter((b) => {
        const k = (b - 0.2) / period
        return Math.abs(k - Math.round(k)) * period < 0.05
      })
      expect(near.length / beats.length).toBeGreaterThan(0.8)
    })
  }
})
