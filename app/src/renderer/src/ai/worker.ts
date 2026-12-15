/// <reference lib="webworker" />
// On-device AI worker: Whisper speech recognition and CLIP image/text embeddings via transformers.js
// (ONNX Runtime WebAssembly — runs on any CPU, including Intel Macs). Running in a worker keeps the
// editor UI responsive while models crunch.
import {
  AutoProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  RawImage,
  env,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
  type TextGenerationPipeline,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type Processor
} from '@huggingface/transformers'
import ortMjs from '@ort-dist/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from '@ort-dist/ort-wasm-simd-threaded.asyncify.wasm?url'
import { CLIP_MODEL, LLM_MODEL, WHISPER_MODEL } from './models'

export type WorkerRequest =
  | { id: number; type: 'transcribe'; audio: Float32Array; language?: string; translate?: boolean }
  | { id: number; type: 'embed-images'; images: Blob[] }
  | { id: number; type: 'embed-text'; texts: string[] }
  | { id: number; type: 'generate'; messages: { role: 'system' | 'user' | 'assistant'; content: string }[]; maxTokens: number }
  | { id: number; type: 'unload' }

export type WorkerResponse =
  | { id: number; type: 'result'; result: unknown }
  | { id: number; type: 'error'; error: string }
  | { id: number; type: 'progress'; stage: 'download' | 'load'; progress: number; file?: string }

declare const self: DedicatedWorkerGlobalScope

const onnx = env.backends.onnx as { wasm: { wasmPaths: unknown; numThreads: number } }
onnx.wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href }
onnx.wasm.numThreads = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2))
// Keep Hugging Face URLs (transformers.js only probes http(s) URLs) but route every request through
// the app's on-disk model cache.
const realFetch = fetch.bind(self)
env.fetch = (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  const hf = 'https://huggingface.co/'
  return realFetch(url.startsWith(hf) ? `vanta-models://hf/${url.slice(hf.length)}` : url, init)
}
env.allowLocalModels = false
env.useBrowserCache = false
env.useWasmCache = false

let currentId = 0
const progress = (info: { status: string; progress?: number; file?: string }): void => {
  if (info.status === 'progress_total' && typeof info.progress === 'number')
    self.postMessage({ id: currentId, type: 'progress', stage: 'download', progress: info.progress / 100 } satisfies WorkerResponse)
}

let asr: Promise<AutomaticSpeechRecognitionPipeline> | null = null
function getAsr(): Promise<AutomaticSpeechRecognitionPipeline> {
  asr ??= pipeline('automatic-speech-recognition', WHISPER_MODEL.repo, {
    dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
    device: 'wasm',
    progress_callback: progress
  }) as Promise<AutomaticSpeechRecognitionPipeline>
  return asr
}

let llm: Promise<TextGenerationPipeline> | null = null
async function getLlm(): Promise<TextGenerationPipeline> {
  if (!llm) {
    // Only one big model in memory at a time on an 8 GB machine.
    await unloadSpeechAndVision()
    llm = pipeline('text-generation', LLM_MODEL.repo, { dtype: LLM_MODEL.dtype, device: 'wasm', progress_callback: progress }) as Promise<TextGenerationPipeline>
  }
  return llm
}

async function unloadSpeechAndVision(): Promise<void> {
  const a = asr
  const c = clip
  asr = null
  clip = null
  await (await a)?.dispose?.()
  const cc = await c
  await Promise.all([cc?.vision.dispose(), cc?.text.dispose()])
}

async function unloadLlm(): Promise<void> {
  const l = llm
  llm = null
  await (await l)?.dispose?.()
}

interface Clip {
  processor: Processor
  vision: PreTrainedModel
  tokenizer: PreTrainedTokenizer
  text: PreTrainedModel
}
let clip: Promise<Clip> | null = null
function getClip(): Promise<Clip> {
  clip ??= (async () => {
    const opts = { dtype: 'q8' as const, device: 'wasm' as const, progress_callback: progress }
    const [processor, vision, tokenizer, text] = await Promise.all([
      AutoProcessor.from_pretrained(CLIP_MODEL.repo, { progress_callback: progress }),
      CLIPVisionModelWithProjection.from_pretrained(CLIP_MODEL.repo, opts),
      AutoTokenizer.from_pretrained(CLIP_MODEL.repo, { progress_callback: progress }),
      CLIPTextModelWithProjection.from_pretrained(CLIP_MODEL.repo, opts)
    ])
    return { processor, vision, tokenizer, text }
  })()
  return clip
}

function normalise(data: Float32Array, dim: number): number[][] {
  const out: number[][] = []
  for (let i = 0; i < data.length; i += dim) {
    const v = Array.from(data.subarray(i, i + dim))
    const n = Math.hypot(...v) || 1
    out.push(v.map((x) => Math.round((x / n) * 1e4) / 1e4))
  }
  return out
}

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.type) {
    case 'transcribe': {
      await unloadLlm()
      const t = await getAsr()
      const out = await t(req.audio, {
        return_timestamps: 'word',
        chunk_length_s: 30,
        stride_length_s: 5,
        ...(req.translate ? { task: 'translate', ...(req.language ? { language: req.language } : {}) } : req.language ? { language: req.language, task: 'transcribe' } : {})
      })
      const r = Array.isArray(out) ? out[0] : out
      return (r.chunks ?? []).map((c: { text: string; timestamp: [number, number | null] }) => ({
        text: c.text.trim(),
        start: c.timestamp[0],
        end: c.timestamp[1] ?? c.timestamp[0] + 0.3
      }))
    }
    case 'embed-images': {
      await unloadLlm()
      const m = await getClip()
      const images = await Promise.all(req.images.map((b) => RawImage.fromBlob(b)))
      const inputs = await m.processor(images)
      const { image_embeds } = await m.vision(inputs)
      return normalise(image_embeds.data as Float32Array, image_embeds.dims[1])
    }
    case 'embed-text': {
      await unloadLlm()
      const m = await getClip()
      const inputs = m.tokenizer(req.texts, { padding: true, truncation: true })
      const { text_embeds } = await m.text(inputs)
      return normalise(text_embeds.data as Float32Array, text_embeds.dims[1])
    }
    case 'generate': {
      const g = await getLlm()
      const out = (await g(req.messages, { max_new_tokens: req.maxTokens, do_sample: false, return_full_text: false })) as unknown as {
        generated_text: string | { role: string; content: string }[]
      }[]
      const gt = out[0]?.generated_text
      return typeof gt === 'string' ? gt : (gt?.at(-1)?.content ?? '')
    }
    case 'unload': {
      // Free model memory — important with 8 GB of RAM.
      await Promise.all([unloadSpeechAndVision(), unloadLlm()])
      return true
    }
  }
}

// Requests are processed one at a time (two cores — parallel inference would only thrash).
let queue = Promise.resolve()
self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  queue = queue.then(async () => {
    currentId = req.id
    try {
      const result = await handle(req)
      self.postMessage({ id: req.id, type: 'result', result } satisfies WorkerResponse)
    } catch (err) {
      self.postMessage({ id: req.id, type: 'error', error: err instanceof Error ? err.message : String(err) } satisfies WorkerResponse)
    }
  })
}
