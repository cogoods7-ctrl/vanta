// Media import, caching and the vanta-media:// protocol that streams local files with Range
// support, so a 10 GB video is never loaded into memory — the <video> element reads what it needs.
import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { app, protocol } from 'electron'
import type { Asset } from '@shared/model'
import { makeProxy, makeThumbStrip, probe, waveform } from './ffmpeg'
import type { JobManager } from './jobs'

export const MEDIA_SCHEME = 'vanta-media'

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif'
}

export function mediaSchemePrivileges(): Electron.CustomScheme {
  return { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } }
}

export function handleMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, async (req) => {
    const url = new URL(req.url)
    const file = decodeURIComponent(url.pathname.replace(/^\/+/, '/'))
    let stat
    try {
      stat = await fs.stat(file)
    } catch {
      return new Response('Not found', { status: 404 })
    }
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    const range = req.headers.get('range')
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      let start = m?.[1] ? Number(m[1]) : 0
      let end = m?.[2] ? Number(m[2]) : stat.size - 1
      if (!m?.[1] && m?.[2]) {
        start = stat.size - Number(m[2])
        end = stat.size - 1
      }
      end = Math.min(end, stat.size - 1)
      if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } })
      const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
      return new Response(stream, {
        status: 206,
        headers: { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes' }
      })
    }
    const stream = Readable.toWeb(createReadStream(file)) as ReadableStream
    return new Response(stream, { headers: { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Content-Type': type, 'Content-Length': String(stat.size), 'Accept-Ranges': 'bytes' } })
  })
}

export const cacheRoot = (): string => path.join(app.getPath('userData'), 'cache')

async function cacheDirFor(file: string, size: number, mtime: number): Promise<string> {
  const key = createHash('sha1').update(`${file}|${size}|${mtime}`).digest('hex').slice(0, 16)
  const dir = path.join(cacheRoot(), key)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])
const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac', '.opus'])

export async function importMedia(paths: string[]): Promise<Asset[]> {
  const out: Asset[] = []
  for (const file of paths) {
    try {
      const stat = await fs.stat(file)
      const pr = await probe(file)
      const ext = path.extname(file).toLowerCase()
      const kind: Asset['kind'] = IMAGE_EXT.has(ext) || pr.isImage ? 'image' : !pr.hasVideo || AUDIO_EXT.has(ext) ? 'audio' : 'video'
      const id = createHash('sha1').update(`${file}|${stat.size}|${stat.mtimeMs}`).digest('hex').slice(0, 12)
      out.push({
        id: `as_${id}`,
        path: file,
        name: path.basename(file),
        kind,
        duration: kind === 'image' ? 5 : pr.duration,
        width: pr.width || 1080,
        height: pr.height || 1920,
        fps: pr.fps,
        hasAudio: pr.hasAudio,
        videoCodec: pr.videoCodec,
        size: stat.size,
        rotation: pr.rotation,
        proxyStatus: 'none'
      })
    } catch (e) {
      console.error('import failed', file, e)
    }
  }
  return out
}

/** Codecs Chromium can't decode smoothly (or at all) on an old Intel Mac. */
function needsProxy(a: Asset): boolean {
  if (a.kind !== 'video') return false
  const heavyCodec = !['h264', 'vp8', 'vp9', 'av1'].includes(a.videoCodec ?? '')
  const big = Math.min(a.width, a.height) > 1080 || a.fps > 40
  return heavyCodec || big
}

export function prepareAsset(asset: Asset, jobs: JobManager, update: (id: string, patch: Partial<Asset>) => void): void {
  void (async () => {
    const stat = await fs.stat(asset.path).catch(() => null)
    if (!stat) return
    const dir = await cacheDirFor(asset.path, stat.size, stat.mtimeMs)

    if (asset.kind !== 'audio' && !asset.thumbs) {
      jobs.add('thumbs', `Thumbnails · ${asset.name}`, async () => {
        const thumbs = await makeThumbStrip(asset, path.join(dir, 'thumbs.jpg'))
        update(asset.id, { thumbs })
      }, 'light')
    }
    if (asset.hasAudio && !asset.waveform) {
      jobs.add('waveform', `Waveform · ${asset.name}`, async ({ signal }) => {
        const cached = path.join(dir, 'waveform.json')
        let peaks: number[]
        try {
          peaks = JSON.parse(await fs.readFile(cached, 'utf8'))
        } catch {
          peaks = await waveform(asset.path, 50, signal)
          await fs.writeFile(cached, JSON.stringify(peaks))
        }
        update(asset.id, { waveform: peaks, peaksPerSecond: 50 })
      }, 'light')
    }
    if (needsProxy(asset) && asset.proxyStatus !== 'ready') {
      const proxy = path.join(dir, 'proxy.mp4')
      const exists = await fs.stat(proxy).then((s) => s.size > 0).catch(() => false)
      if (exists) {
        update(asset.id, { proxyPath: proxy, proxyStatus: 'ready' })
        return
      }
      update(asset.id, { proxyStatus: 'pending' })
      jobs.add('proxy', `Optimising for playback · ${asset.name}`, async ({ signal, progress }) => {
        const tmp = path.join(dir, 'proxy.tmp.mp4')
        try {
          await makeProxy(asset, tmp, { signal, onProgress: (s) => progress(Math.min(0.99, s / Math.max(1, asset.duration))) })
          await fs.rename(tmp, proxy)
          update(asset.id, { proxyPath: proxy, proxyStatus: 'ready' })
        } catch (e) {
          update(asset.id, { proxyStatus: 'failed' })
          throw e
        }
      })
    }
  })()
}
