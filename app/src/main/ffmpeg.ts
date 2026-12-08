// ffmpeg / ffprobe process helpers. No Electron imports, so this is testable in plain Node.
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Asset } from '@shared/model'
import type { EncoderOptions, RenderPlan } from '@shared/render'

const req = createRequire(import.meta.url)

/** In a packaged app the binaries live in app.asar.unpacked. */
const unpacked = (p: string): string => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)

export const ffmpegPath: string = unpacked(process.env.VANTA_FFMPEG || (req('ffmpeg-static') as string))
export const ffprobePath: string = unpacked(process.env.VANTA_FFPROBE || (req('ffprobe-static') as { path: string }).path)

export interface RunOptions {
  onProgress?: (seconds: number) => void
  signal?: AbortSignal
  /** Collect stdout as a Buffer (for raw PCM / image pipes). */
  binary?: boolean
}

export function run(bin: string, args: string[], opts: RunOptions = {}): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let err = ''
    const abort = (): void => {
      child.kill('SIGKILL')
    }
    opts.signal?.addEventListener('abort', abort)
    child.stdout!.on('data', (d: Buffer) => {
      if (opts.onProgress) {
        const m = /out_time_us=(\d+)/.exec(d.toString())
        if (m) opts.onProgress(Number(m[1]) / 1e6)
      }
      if (opts.binary || !opts.onProgress) out.push(d)
    })
    child.stderr!.on('data', (d: Buffer) => {
      err += d.toString()
      if (err.length > 200_000) err = err.slice(-100_000)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', abort)
      if (opts.signal?.aborted) reject(new Error('Cancelled'))
      else if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err })
      else reject(new Error(`${path.basename(bin)} exited with ${code}: ${err.split('\n').slice(-12).join('\n')}`))
    })
  })
}

export interface ProbeResult {
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  hasVideo: boolean
  videoCodec?: string
  rotation: number
  isImage: boolean
}

export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file])
  const j = JSON.parse(stdout.toString())
  const v = j.streams.find((s: { codec_type: string; disposition?: { attached_pic?: number } }) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const a = j.streams.find((s: { codec_type: string }) => s.codec_type === 'audio')
  const imageCodecs = ['png', 'mjpeg', 'jpeg', 'webp', 'bmp', 'tiff', 'gif']
  const isImage = !!v && imageCodecs.includes(v.codec_name) && (!j.format.duration || Number(j.format.duration) < 0.1 || j.format.format_name.includes('image2') || j.format.format_name.includes('_pipe'))
  let rotation = 0
  const sd = v?.side_data_list?.find((s: { rotation?: number }) => typeof s.rotation === 'number')
  if (sd) rotation = Number(sd.rotation)
  else if (v?.tags?.rotate) rotation = Number(v.tags.rotate)
  let width = v?.width ?? 0
  let height = v?.height ?? 0
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width] // ffmpeg auto-rotates on decode
  const [n, d] = String(v?.avg_frame_rate || v?.r_frame_rate || '30/1').split('/').map(Number)
  const fps = d ? n / d : 30
  return {
    duration: Number(j.format.duration ?? v?.duration ?? a?.duration ?? 0),
    width,
    height,
    fps: Number.isFinite(fps) && fps > 0 && fps < 240 ? fps : 30,
    hasAudio: !!a,
    hasVideo: !!v,
    videoCodec: v?.codec_name,
    rotation,
    isImage
  }
}

let encoderCache: string[] | null = null
export async function availableEncoders(): Promise<string[]> {
  if (encoderCache) return encoderCache
  const { stdout } = await run(ffmpegPath, ['-hide_banner', '-encoders'])
  encoderCache = stdout
    .toString()
    .split('\n')
    .map((l) => /^\s*V\S*\s+(\S+)/.exec(l)?.[1])
    .filter((x): x is string => !!x)
  return encoderCache
}

/** Hardware H.264 on macOS (fast on Intel Macs), libx264 everywhere else. */
export async function pickVideoEncoder(): Promise<string> {
  if (process.platform === 'darwin' && (await availableEncoders()).includes('h264_videotoolbox')) return 'h264_videotoolbox'
  return 'libx264'
}

/** Low-resolution H.264 proxy for smooth preview of 4K / HEVC footage on older Macs. */
export async function makeProxy(asset: Asset, out: string, opts: RunOptions = {}): Promise<void> {
  const enc = await pickVideoEncoder()
  const args = ['-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats']
  if (process.platform === 'darwin') args.push('-hwaccel', 'videotoolbox')
  args.push('-i', asset.path, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:540:flags=fast_bilinear,format=yuv420p')
  if (enc === 'h264_videotoolbox') args.push('-c:v', enc, '-b:v', '2M', '-allow_sw', '1')
  else args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-tune', 'fastdecode')
  args.push('-g', '15', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out)
  await run(ffmpegPath, args, opts)
}

/** Horizontal sprite of thumbnails for the timeline. */
export async function makeThumbStrip(asset: Asset, out: string): Promise<Asset['thumbs']> {
  const tileHeight = 64
  const tileWidth = Math.max(16, Math.round((asset.width / Math.max(1, asset.height)) * tileHeight))
  if (asset.kind === 'image') {
    await run(ffmpegPath, ['-hide_banner', '-y', '-i', asset.path, '-vf', `scale=${tileWidth}:${tileHeight}`, '-frames:v', '1', out])
    return { path: out, count: 1, interval: 1e9, tileWidth, tileHeight }
  }
  const count = Math.min(60, Math.max(1, Math.ceil(asset.duration / 2)))
  const interval = asset.duration / count
  // Fast seek per frame instead of decoding the whole file (important for long videos).
  const args = ['-hide_banner', '-y', '-nostdin']
  for (let i = 0; i < count; i++) args.push('-ss', (i * interval + Math.min(0.2, interval / 2)).toFixed(2), '-i', asset.path)
  const scaled = Array.from({ length: count }, (_, i) => `[${i}:v:0]scale=${tileWidth}:${tileHeight},setsar=1,trim=end_frame=1[t${i}]`).join(';')
  const stack = `${Array.from({ length: count }, (_, i) => `[t${i}]`).join('')}${count > 1 ? `hstack=inputs=${count}` : 'null'}[o]`
  if (count <= 20) {
    await run(ffmpegPath, [...args, '-filter_complex', `${scaled};${stack}`, '-map', '[o]', '-frames:v', '1', '-q:v', '5', out])
  } else {
    // Too many inputs for one process on a small machine: grab frames one at a time.
    const dir = `${out}.d`
    await fs.mkdir(dir, { recursive: true })
    for (let i = 0; i < count; i++) {
      await run(ffmpegPath, ['-hide_banner', '-y', '-nostdin', '-ss', (i * interval + 0.2).toFixed(2), '-i', asset.path, '-frames:v', '1', '-vf', `scale=${tileWidth}:${tileHeight},setsar=1`, '-q:v', '5', `${dir}/${String(i).padStart(3, '0')}.jpg`])
    }
    await run(ffmpegPath, ['-hide_banner', '-y', '-framerate', '1', '-i', `${dir}/%03d.jpg`, '-vf', `tile=${count}x1`, '-frames:v', '1', '-q:v', '5', out])
    await fs.rm(dir, { recursive: true, force: true })
  }
  return { path: out, count, interval, tileWidth, tileHeight }
}

/** Audio peaks (0..1) at `perSecond` resolution, streamed so long files never sit in memory. */
export function waveform(file: string, perSecond = 50, signal?: AbortSignal): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const rate = 8000
    const child = spawn(ffmpegPath, ['-hide_banner', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'])
    const samplesPerPeak = Math.floor(rate / perSecond)
    const peaks: number[] = []
    let cur = 0
    let n = 0
    let carry: Buffer | null = null
    signal?.addEventListener('abort', () => child.kill('SIGKILL'))
    child.stdout.on('data', (chunk: Buffer) => {
      let buf = carry ? Buffer.concat([carry, chunk]) : chunk
      const usable = buf.length - (buf.length % 2)
      carry = usable < buf.length ? buf.subarray(usable) : null
      buf = buf.subarray(0, usable)
      for (let i = 0; i < buf.length; i += 2) {
        const v = Math.abs(buf.readInt16LE(i)) / 32768
        if (v > cur) cur = v
        if (++n >= samplesPerPeak) {
          peaks.push(Math.round(cur * 1000) / 1000)
          cur = 0
          n = 0
        }
      }
    })
    child.stderr.resume()
    child.on('error', reject)
    child.on('close', (code) => (code === 0 || peaks.length ? resolve(peaks) : reject(new Error(`waveform failed (${code})`))))
  })
}

/** 16 kHz mono float32 PCM for speech recognition. */
export async function pcm16k(file: string, signal?: AbortSignal, start = 0, duration?: number): Promise<Float32Array> {
  const range = duration ? ['-ss', start.toFixed(3), '-t', duration.toFixed(3)] : []
  const { stdout } = await run(ffmpegPath, ['-hide_banner', '-nostdin', ...range, '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'], { binary: true, signal })
  return new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4))
}

/** Silence ranges (source time) via ffmpeg's silencedetect. */
export async function detectSilence(file: string, noiseDb = -35, minDur = 0.4, signal?: AbortSignal): Promise<[number, number][]> {
  const { stderr } = await run(ffmpegPath, ['-hide_banner', '-nostdin', '-i', file, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-'], { signal })
  const out: [number, number][] = []
  let start: number | null = null
  for (const line of stderr.split('\n')) {
    const s = /silence_start: (-?[\d.]+)/.exec(line)
    const e = /silence_end: ([\d.]+)/.exec(line)
    if (s) start = Math.max(0, Number(s[1]))
    if (e && start !== null) {
      out.push([start, Number(e[1])])
      start = null
    }
  }
  return out
}

/** Grab single frames as JPEG buffers at the given source times (fast seek). */
export async function grabFrames(file: string, times: number[], width: number, signal?: AbortSignal): Promise<Buffer[]> {
  const out: Buffer[] = []
  for (const t of times) {
    if (signal?.aborted) throw new Error('Cancelled')
    const { stdout } = await run(
      ffmpegPath,
      ['-hide_banner', '-nostdin', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'],
      { binary: true, signal }
    )
    out.push(stdout)
  }
  return out
}

export interface RenderProgress {
  phase: 'render' | 'finalize'
  /** 0..1 */
  progress: number
}

export async function executeRenderPlan(
  plan: RenderPlan,
  workDir: string,
  opts: { onProgress?: (p: RenderProgress) => void; signal?: AbortSignal } = {}
): Promise<void> {
  await fs.mkdir(workDir, { recursive: true })
  await fs.writeFile(plan.assPath, plan.assContent)
  let done = 0
  for (const c of plan.chunks) {
    await fs.writeFile(c.filterPath, c.filterScript)
    await run(ffmpegPath, c.args, {
      signal: opts.signal,
      onProgress: (s) => opts.onProgress?.({ phase: 'render', progress: Math.min(1, (done + s) / plan.duration) })
    })
    done += c.t1 - c.t0
  }
  await fs.writeFile(`${workDir}/video.txt`, plan.concatVideoList)
  await fs.writeFile(`${workDir}/audio.txt`, plan.concatAudioList)
  opts.onProgress?.({ phase: 'finalize', progress: 0.99 })
  await run(ffmpegPath, plan.finalArgs, { signal: opts.signal })
  opts.onProgress?.({ phase: 'finalize', progress: 1 })
}

export type { EncoderOptions }
