// Background removal: MediaPipe's selfie segmenter (~250 KB, CPU/WebAssembly) finds the person in
// each frame; the grey masks are encoded into a matte video the preview and the export both use.
import { ImageSegmenter } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe-wasm/vision_wasm_internal.js?url'
import wasmBinaryPath from '@mediapipe-wasm/vision_wasm_internal.wasm?url'
import modelUrl from '../../../../resources/models-bundled/selfie_segmenter.tflite?url'
import type { Asset } from '@shared/model'
import { useStore } from '../store'
import { runLocalJob } from '../localJobs'

const MATTE_FPS = 15
const MATTE_WIDTH = 320
const CHUNK = 4 // seconds decoded per request

let segmenter: Promise<ImageSegmenter> | null = null
function getSegmenter(): Promise<ImageSegmenter> {
  segmenter ??= ImageSegmenter.createFromOptions(
    { wasmLoaderPath, wasmBinaryPath },
    { baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' }, runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true }
  )
  return segmenter
}

/** Confidence → crisp-but-soft alpha, blended with the previous frame to stop edges flickering. */
export function maskToGrey(conf: Float32Array, prev: Uint8Array | null, out: Uint8Array): void {
  for (let i = 0; i < conf.length; i++) {
    const k = Math.min(1, Math.max(0, (conf[i] - 0.25) / 0.5))
    const v = k * k * (3 - 2 * k) * 255
    out[i] = prev ? Math.round(v * 0.7 + prev[i] * 0.3) : Math.round(v)
  }
}

export async function buildMatte(asset: Asset): Promise<NonNullable<Asset['matte']>> {
  const width = MATTE_WIDTH
  const height = Math.max(2, Math.round((MATTE_WIDTH * asset.height) / asset.width / 2) * 2)
  return runLocalJob('matte', `Finding the person · ${asset.name}`, async ({ progress, signal }) => {
    const seg = await getSegmenter()
    const id = await window.vanta.matteBegin(asset.id, width, height, MATTE_FPS)
    const frameBytes = width * height * 4
    let prev: Uint8Array | null = null
    try {
      for (let start = 0; start < asset.duration; start += CHUNK) {
        if (signal.aborted) throw new Error('Cancelled')
        const dur = Math.min(CHUNK, asset.duration - start)
        const raw = await window.vanta.rawFrames(asset, start, dur, MATTE_FPS, width, height)
        const n = Math.floor(raw.byteLength / frameBytes)
        if (!n) continue
        const grey = new Uint8Array(n * width * height)
        for (let f = 0; f < n; f++) {
          const img = new ImageData(new Uint8ClampedArray(raw.slice(f * frameBytes, (f + 1) * frameBytes)), width, height)
          const res = seg.segment(img)
          const mask = res.confidenceMasks?.[0]
          const out = grey.subarray(f * width * height, (f + 1) * width * height)
          if (mask) maskToGrey(mask.getAsFloat32Array(), prev, out)
          prev = out
          res.close()
        }
        await window.vanta.matteWrite(id, grey)
        progress(Math.min(0.99, (start + dur) / asset.duration), `Finding the person… ${Math.round(((start + dur) / asset.duration) * 100)}%`)
      }
      const path = await window.vanta.matteEnd(id)
      if (!path) throw new Error('Matte was not saved')
      return { path, fps: MATTE_FPS, width, height }
    } catch (e) {
      await window.vanta.matteEnd(id, true)
      throw e
    }
  })
}

/** Make sure the asset has a matte (built once, kept with the project). */
export async function ensureMatte(asset: Asset): Promise<Asset['matte']> {
  if (asset.matte) {
    const [ok] = await window.vanta.exists([asset.matte.path])
    if (ok) return asset.matte
  }
  const matte = await buildMatte(asset)
  useStore.getState().patchAsset(asset.id, { matte })
  return matte
}
