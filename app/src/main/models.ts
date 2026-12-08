// Model files are fetched from Hugging Face once, saved under ~/Library/Application Support/Vanta/models,
// and served from disk afterwards through the vanta-models:// scheme — so AI works offline after the
// first use and nothing is re-downloaded on each launch.
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { app, net, protocol } from 'electron'

export const MODEL_SCHEME = 'vanta-models'
const HF = 'https://huggingface.co'

export const modelsDir = (): string => path.join(app.getPath('userData'), 'models')

export function modelSchemePrivileges(): Electron.CustomScheme {
  return { scheme: MODEL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
}

const inflight = new Map<string, Promise<void>>()

/** Download a Hugging Face file to the local cache (deduplicated). */
export function ensureHfFile(rel: string, onProgress?: (loaded: number, total: number) => void): Promise<string> {
  const dest = path.join(modelsDir(), 'hf', rel)
  const run = async (): Promise<void> => {
    try {
      const s = await fs.stat(dest)
      if (s.size > 0) return
    } catch {
      /* not cached */
    }
    await fs.mkdir(path.dirname(dest), { recursive: true })
    const res = await net.fetch(`${HF}/${rel}`)
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${rel}`)
    const total = Number(res.headers.get('content-length') ?? 0)
    const tmp = `${dest}.part`
    const out = createWriteStream(tmp)
    let loaded = 0
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      loaded += value.byteLength
      onProgress?.(loaded, total)
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
    await fs.rename(tmp, dest)
  }
  let p = inflight.get(dest)
  if (!p) {
    p = run().finally(() => inflight.delete(dest))
    inflight.set(dest, p)
  }
  return p.then(() => dest)
}

async function saveStream(body: ReadableStream<Uint8Array>, dest: string): Promise<void> {
  const tmp = `${dest}.${process.pid}.${Date.now()}.part`
  try {
    await fs.mkdir(path.dirname(dest), { recursive: true })
    const out = createWriteStream(tmp)
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
    await fs.rename(tmp, dest)
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

export function handleModelProtocol(): void {
  protocol.handle(MODEL_SCHEME, async (req) => {
    // vanta-models://hf/<org>/<model>/resolve/<rev>/<file>
    const url = new URL(req.url)
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    if (url.host !== 'hf' || rel.includes('..')) return new Response('Bad request', { status: 400 })
    const cached = path.join(modelsDir(), 'hf', rel)
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range' }
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') ?? '')
    try {
      const s = await fs.stat(cached)
      if (s.size > 0) {
        if (range) {
          const start = Number(range[1])
          const end = range[2] ? Math.min(Number(range[2]), s.size - 1) : s.size - 1
          return new Response(Readable.toWeb(createReadStream(cached, { start, end })) as ReadableStream, {
            status: 206,
            headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${s.size}` }
          })
        }
        return new Response(Readable.toWeb(createReadStream(cached)) as ReadableStream, {
          headers: { ...headers, 'Content-Length': String(s.size), 'Content-Type': 'application/octet-stream' }
        })
      }
    } catch {
      /* fall through to download */
    }
    if (range) {
      // Existence/size probe: forward the small range request, don't download the whole file.
      try {
        const res = await net.fetch(`${HF}/${rel}`, { headers: { Range: req.headers.get('range')! } })
        const body = await res.arrayBuffer()
        const h: Record<string, string> = { ...headers, 'Content-Length': String(body.byteLength) }
        const cr = res.headers.get('content-range')
        if (cr) h['Content-Range'] = cr
        return new Response(res.status === 404 ? null : body, { status: res.status, headers: h })
      } catch (e) {
        return new Response(`Model download failed: ${(e as Error).message}`, { status: 502, headers })
      }
    }
    try {
      // Stream to the renderer (so it can show download progress) while saving to disk.
      const res = await net.fetch(`${HF}/${rel}`)
      if (!res.ok || !res.body) return new Response(null, { status: res.status, headers }) // optional files 404
      const [toDisk, toPage] = res.body.tee()
      void saveStream(toDisk, cached)
      const len = res.headers.get('content-length')
      return new Response(toPage, { headers: { ...headers, 'Content-Type': 'application/octet-stream', ...(len ? { 'Content-Length': len } : {}) } })
    } catch (e) {
      return new Response(`Model download failed: ${(e as Error).message}. Check your internet connection.`, { status: 502, headers })
    }
  })
}

export async function hfDownloaded(repo: string, files: string[]): Promise<boolean> {
  for (const f of files) {
    try {
      const s = await fs.stat(path.join(modelsDir(), 'hf', repo, 'resolve', 'main', f))
      if (!s.size) return false
    } catch {
      return false
    }
  }
  return true
}
