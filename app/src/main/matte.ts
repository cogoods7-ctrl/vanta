// Person mattes: the renderer segments frames (MediaPipe) and streams grey masks here, where ffmpeg
// encodes them into a small video that the preview and the exporter use as a mask.
import { type ChildProcess, spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ffmpegPath, run } from './ffmpeg'

/** Raw RGBA frames of [start, start+duration) at `fps`, scaled to `width` x `height`. */
export async function rawFrames(file: string, start: number, duration: number, fps: number, width: number, height: number, signal?: AbortSignal): Promise<Buffer> {
  const { stdout } = await run(
    ffmpegPath,
    ['-hide_banner', '-nostdin', '-ss', start.toFixed(3), '-t', duration.toFixed(3), '-i', file, '-an', '-sn', '-vf', `fps=${fps},scale=${width}:${height}:flags=bilinear`, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'],
    { binary: true, signal }
  )
  return stdout
}

interface Writer {
  child: ChildProcess
  out: string
  done: Promise<void>
}

const writers = new Map<string, Writer>()
let seq = 0

export async function beginMatte(dir: string, width: number, height: number, fps: number): Promise<string> {
  await fs.mkdir(dir, { recursive: true })
  const out = path.join(dir, `matte-${Date.now().toString(36)}.mp4`)
  const child = spawn(
    ffmpegPath,
    ['-hide_banner', '-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-g', String(fps), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  )
  let err = ''
  child.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)))
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Matte encode failed: ${err.split('\n').slice(-4).join(' ')}`))))
  })
  done.catch(() => undefined)
  const id = `m${++seq}`
  writers.set(id, { child, out, done })
  return id
}

export function writeMatte(id: string, frames: Uint8Array): Promise<void> {
  const w = writers.get(id)
  if (!w) return Promise.reject(new Error('Matte writer closed'))
  return new Promise((resolve, reject) => {
    const ok = w.child.stdin!.write(Buffer.from(frames.buffer, frames.byteOffset, frames.byteLength), (e) => (e ? reject(e) : undefined))
    if (ok) resolve()
    else w.child.stdin!.once('drain', () => resolve())
  })
}

export async function endMatte(id: string, cancel = false): Promise<string | null> {
  const w = writers.get(id)
  if (!w) return null
  writers.delete(id)
  if (cancel) {
    w.child.kill('SIGKILL')
    await fs.rm(w.out, { force: true })
    return null
  }
  w.child.stdin!.end()
  await w.done
  return w.out
}
