// Serves the editor UI from vanta-app:// with cross-origin isolation headers. Isolation unlocks
// SharedArrayBuffer for WebAssembly threads, so the on-device AI models use every CPU core instead
// of one (file:// pages can't be isolated).
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'

export const APP_SCHEME = 'vanta-app'
export const ISOLATION_HEADERS = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
  '.tflite': 'application/octet-stream', '.map': 'application/json'
}

export function appSchemePrivileges(): Electron.CustomScheme {
  return { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }
}

export function handleAppProtocol(root: string): void {
  protocol.handle(APP_SCHEME, async (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html'
    const file = path.resolve(root, rel)
    if (!file.startsWith(path.resolve(root) + path.sep)) return new Response('Forbidden', { status: 403 })
    try {
      const st = await fs.stat(file)
      return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
        headers: { ...ISOLATION_HEADERS, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': String(st.size), 'Cross-Origin-Resource-Policy': 'same-origin' }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
