// Auto-reframe: detect faces on sampled frames (MediaPipe BlazeFace, ~230 KB, runs on the CPU in
// WebAssembly) and build a smoothed horizontal track the 9:16 crop follows.
import { FaceDetector } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe-wasm/vision_wasm_internal.js?url'
import wasmBinaryPath from '@mediapipe-wasm/vision_wasm_internal.wasm?url'
import modelUrl from '../../../../resources/models-bundled/blaze_face_short_range.tflite?url'
import type { Asset, FaceTrack } from '@shared/model'
import { useStore } from '../store'

let detector: Promise<FaceDetector> | null = null
export function getDetector(): Promise<FaceDetector> {
  detector ??= FaceDetector.createFromOptions(
    { wasmLoaderPath, wasmBinaryPath },
    { baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' }, runningMode: 'IMAGE', minDetectionConfidence: 0.5 }
  )
  return detector
}

interface Sample {
  t: number
  cx: number | null
  cy: number | null
}

/** Centered moving average, then limit how fast the virtual camera may pan. */
export function smoothTrack(raw: Sample[], maxSpeed = 0.35): FaceTrack {
  // Fill gaps (no face) with the nearest known position.
  let last: Sample | undefined = raw.find((s) => s.cx !== null)
  const filled = raw.map((s) => {
    if (s.cx !== null) last = s
    return { t: s.t, cx: s.cx ?? last?.cx ?? 0.5, cy: s.cy ?? last?.cy ?? 0.5 }
  })
  const win = 3
  const avg = filled.map((s, i) => {
    let sx = 0
    let sy = 0
    let n = 0
    for (let j = Math.max(0, i - win); j <= Math.min(filled.length - 1, i + win); j++) {
      sx += filled[j].cx
      sy += filled[j].cy
      n++
    }
    return { t: s.t, cx: sx / n, cy: sy / n }
  })
  // Dead zone: ignore tiny head movements so the frame doesn't wobble.
  const out: FaceTrack['samples'] = []
  for (const s of avg) {
    const prev = out[out.length - 1]
    if (!prev) {
      out.push(s)
      continue
    }
    const dt = Math.max(1e-3, s.t - prev.t)
    let cx = Math.abs(s.cx - prev.cx) < 0.03 ? prev.cx : s.cx
    cx = prev.cx + Math.max(-maxSpeed * dt, Math.min(maxSpeed * dt, cx - prev.cx))
    out.push({ t: s.t, cx, cy: s.cy })
  }
  return { samples: out }
}

export async function trackFaces(asset: Asset, onProgress?: (p: number) => void): Promise<FaceTrack> {
  const det = await getDetector()
  // ~2 samples/s for short clips, sparser for long ones (cap 300 frames).
  const step = Math.max(0.5, asset.duration / 300)
  const times: number[] = []
  for (let t = 0; t < asset.duration; t += step) times.push(t)
  const raw: Sample[] = []
  let prevX = 0.5
  for (let i = 0; i < times.length; i += 12) {
    const batch = times.slice(i, i + 12)
    const frames = await window.vanta.grabFrames(asset, batch, 320)
    for (let j = 0; j < frames.length; j++) {
      const bmp = await createImageBitmap(new Blob([frames[j] as BlobPart], { type: 'image/jpeg' }))
      const res = det.detect(bmp)
      let best: { cx: number; cy: number; score: number } | null = null
      for (const d of res.detections) {
        const b = d.boundingBox
        if (!b) continue
        const cx = (b.originX + b.width / 2) / bmp.width
        const cy = (b.originY + b.height / 2) / bmp.height
        // Prefer big faces near where the subject was last seen.
        const score = (b.width * b.height) / (bmp.width * bmp.height) - Math.abs(cx - prevX) * 0.05
        if (!best || score > best.score) best = { cx, cy, score }
      }
      bmp.close()
      if (best) prevX = best.cx
      raw.push({ t: batch[j], cx: best?.cx ?? null, cy: best?.cy ?? null })
    }
    onProgress?.(Math.min(1, (i + batch.length) / times.length))
  }
  return smoothTrack(raw)
}

/** Analyse an asset (once) and store its face track. */
export async function autoReframe(asset: Asset): Promise<void> {
  const st = useStore.getState()
  try {
    st.notify(`Tracking faces in ${asset.name}…`)
    const track = await trackFaces(asset)
    useStore.getState().patchAsset(asset.id, { faceTrack: track })
    const found = track.samples.length > 0
    useStore.getState().notify(found ? 'Auto-reframe ready' : 'No faces found — the frame will stay centred')
  } catch (e) {
    useStore.getState().notify(`Face tracking failed (${(e as Error).message}) — keeping the crop centred`, 'error')
    throw e
  }
}
