// Beat detection for an asset's audio (maths in shared/beats.ts).
import type { Asset } from '@shared/model'
import { detectBeatsPcm } from '@shared/beats'

/** Beats for a whole asset (first 10 minutes). */
export async function detectBeats(asset: Asset): Promise<{ beats: number[]; bpm: number }> {
  const dur = Math.min(asset.duration, 600)
  const pcm = await window.vanta.pcm(asset.path, 0, dur)
  return detectBeatsPcm(pcm)
}
