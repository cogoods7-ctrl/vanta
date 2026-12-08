// Scene search: CLIP looks at frames sampled through each video once ("indexing"), then any text
// query ("dog on the beach", "close-up of hands") is matched against them, all on-device.
import type { Asset, SceneFrame } from '@shared/model'
import { sourceToTimeline } from '@shared/timeline'
import { useStore } from '../store'
import { callWorker } from './client'
import { CLIP_MODEL } from './models'
import { runLocalJob } from '../localJobs'

const S = useStore.getState
export const CLIP_FILES = ['onnx/vision_model_quantized.onnx', 'onnx/text_model_quantized.onnx']

export interface SceneHit {
  assetId: string
  assetName: string
  /** Source time in the asset. */
  t: number
  /** Timeline time, if this moment is on the timeline. */
  timeline?: number
  score: number
  thumb?: string
}

const BATCH = 8

export async function indexAsset(asset: Asset): Promise<SceneFrame[]> {
  const cached = await window.vanta.cacheGet<SceneFrame[]>(asset.id, 'scenes-clip-b32')
  if (cached?.length) return cached
  const downloaded = await window.vanta.modelDownloaded(CLIP_MODEL.repo, CLIP_FILES)
  return runLocalJob('scenes', downloaded ? `Indexing scenes in ${asset.name}` : `Downloading scene model (${CLIP_MODEL.sizeMB} MB)`, async ({ progress, signal }) => {
    // One frame every ~2s (sparser for long videos, at most 240 frames).
    const step = Math.max(2, asset.duration / 240)
    const times: number[] = []
    for (let t = Math.min(0.5, asset.duration / 2); t < asset.duration; t += step) times.push(Math.round(t * 100) / 100)
    const frames: SceneFrame[] = []
    for (let i = 0; i < times.length; i += BATCH) {
      if (signal.aborted) throw new Error('Cancelled')
      const batch = times.slice(i, i + BATCH)
      const jpegs = await window.vanta.grabFrames(asset, batch, 256)
      const blobs = jpegs.map((j) => new Blob([j as BlobPart], { type: 'image/jpeg' }))
      const emb = await callWorker<number[][]>({ type: 'embed-images', images: blobs }, (p) => i === 0 && progress(p * 0.2, 'Loading model'))
      emb.forEach((e, k) => frames.push({ t: batch[k], embedding: e }))
      progress(Math.min(1, (i + batch.length) / times.length))
    }
    await window.vanta.cacheSet(asset.id, 'scenes-clip-b32', frames)
    return frames
  })
}

/** Index every imported video that hasn't been indexed yet. */
export async function indexProject(): Promise<number> {
  const todo = S().project.assets.filter((a) => a.kind === 'video' && !a.scenes?.length)
  for (const a of todo) {
    const scenes = await indexAsset(a)
    S().patchAsset(a.id, { scenes })
  }
  return todo.length
}

const dot = (a: number[], b: number[]): number => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export async function searchScenes(query: string, limit = 8): Promise<SceneHit[]> {
  await indexProject()
  const assets = S().project.assets.filter((a) => a.scenes?.length)
  const [q] = await callWorker<number[][]>({ type: 'embed-text', texts: [`a photo of ${query.trim()}`] })
  const all: SceneHit[] = []
  for (const a of assets) for (const f of a.scenes!) all.push({ assetId: a.id, assetName: a.name, t: f.t, score: dot(q, f.embedding) })
  all.sort((x, y) => y.score - x.score)
  // Keep distinct moments (not five frames of the same shot).
  const hits: SceneHit[] = []
  for (const h of all) {
    if (hits.some((x) => x.assetId === h.assetId && Math.abs(x.t - h.t) < 4)) continue
    hits.push(h)
    if (hits.length >= limit) break
  }
  const clips = S().project.clips
  for (const h of hits) {
    const c = clips.find((c) => c.assetId === h.assetId && h.t >= c.in && h.t < c.out)
    if (c) h.timeline = sourceToTimeline(c, h.t)
  }
  // Thumbnails for the results.
  for (const a of assets) {
    const mine = hits.filter((h) => h.assetId === a.id)
    if (!mine.length) continue
    const jpegs = await window.vanta.grabFrames(a, mine.map((h) => h.t), 200)
    mine.forEach((h, i) => (h.thumb = URL.createObjectURL(new Blob([jpegs[i] as BlobPart], { type: 'image/jpeg' }))))
  }
  return hits
}
