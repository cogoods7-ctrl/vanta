// Beat detection for music: onset envelope → tempo by autocorrelation → beat times by dynamic programming.
import type { Asset } from '@shared/model'

const SR = 16000
const HOP = 256 // 62.5 frames per second
const FPS = SR / HOP

/** Onset strength per frame: rise in log energy across 4 frequency bands. */
export function onsetEnvelope(pcm: Float32Array): Float32Array {
  const n = Math.floor(pcm.length / HOP)
  const env = new Float32Array(n)
  // Simple band split with one-pole filters: low (<200 Hz), low-mid, high-mid, high.
  const coef = (fc: number): number => Math.exp((-2 * Math.PI * fc) / SR)
  const a1 = coef(200)
  const a2 = coef(1000)
  const a3 = coef(4000)
  let l1 = 0
  let l2 = 0
  let l3 = 0
  const prev = [0, 0, 0, 0]
  const band = [0, 0, 0, 0]
  for (let f = 0; f < n; f++) {
    band.fill(0)
    for (let i = f * HOP; i < (f + 1) * HOP; i++) {
      const x = pcm[i]
      l1 = (1 - a1) * x + a1 * l1
      l2 = (1 - a2) * x + a2 * l2
      l3 = (1 - a3) * x + a3 * l3
      band[0] += l1 * l1
      band[1] += (l2 - l1) * (l2 - l1)
      band[2] += (l3 - l2) * (l3 - l2)
      band[3] += (x - l3) * (x - l3)
    }
    let s = 0
    for (let b = 0; b < 4; b++) {
      const e = Math.log(1e-6 + band[b] / HOP)
      // Low band counts double: kicks carry the beat in most music.
      s += Math.max(0, e - prev[b]) * (b === 0 ? 2 : 1)
      prev[b] = e
    }
    env[f] = s
  }
  // Remove the local average so steady loud passages don't look like onsets.
  const out = new Float32Array(n)
  const W = Math.round(FPS * 0.5)
  let acc = 0
  for (let i = 0; i < n; i++) {
    acc += env[i]
    if (i >= W) acc -= env[i - W]
    out[i] = Math.max(0, env[i] - acc / Math.min(i + 1, W))
  }
  return out
}

/** Beat period in frames, by autocorrelation weighted toward ~120 BPM. */
export function estimatePeriod(env: Float32Array): number {
  const minLag = Math.floor((FPS * 60) / 190)
  const maxLag = Math.ceil((FPS * 60) / 65)
  let best = Math.round((FPS * 60) / 120)
  let bestScore = -Infinity
  const n = env.length
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag]
    s /= n - lag
    // Log-Gaussian preference centred on 120 BPM (as in common beat trackers).
    const bpm = (FPS * 60) / lag
    const w = Math.exp(-0.5 * Math.log2(bpm / 120) ** 2 / 0.9 ** 2)
    if (s * w > bestScore) {
      bestScore = s * w
      best = lag
    }
  }
  return best
}

/** Beat frames by dynamic programming (Ellis 2007). */
export function trackBeats(env: Float32Array, period: number, tightness = 100): number[] {
  const n = env.length
  if (!n) return []
  const max = env.reduce((m, v) => Math.max(m, v), 0) || 1
  const o = Float32Array.from(env, (v) => v / max)
  const score = new Float32Array(n)
  const back = new Int32Array(n).fill(-1)
  for (let t = 0; t < n; t++) {
    let best = 0
    let arg = -1
    const lo = Math.max(0, t - Math.round(2 * period))
    const hi = t - Math.round(period / 2)
    for (let p = lo; p <= hi; p++) {
      const c = score[p] - tightness * Math.log((t - p) / period) ** 2 * 0.01
      if (c > best) {
        best = c
        arg = p
      }
    }
    score[t] = o[t] + best
    back[t] = arg
  }
  // Start from the best score in the last period.
  let t = n - 1
  let bs = -Infinity
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > bs) { bs = score[i]; t = i }
  const beats: number[] = []
  while (t >= 0) {
    beats.push(t)
    t = back[t]
  }
  return beats.reverse()
}

export function detectBeatsPcm(pcm: Float32Array): { beats: number[]; bpm: number } {
  const env = onsetEnvelope(pcm)
  const period = estimatePeriod(env)
  const frames = trackBeats(env, period)
  return { beats: frames.map((f) => Math.round((f / FPS) * 1000) / 1000), bpm: Math.round(((FPS * 60) / period) * 10) / 10 }
}

/** Beats for a whole asset (first 10 minutes). */
export async function detectBeats(asset: Asset): Promise<{ beats: number[]; bpm: number }> {
  const dur = Math.min(asset.duration, 600)
  const pcm = await window.vanta.pcm(asset.path, 0, dur)
  return detectBeatsPcm(pcm)
}
