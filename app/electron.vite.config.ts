import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const require = createRequire(import.meta.url)
const mediapipeWasm = resolve(dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm')
// onnxruntime-web's package exports hide its wasm files; alias the dist folder so we can bundle them
// instead of letting transformers.js fetch them from a CDN at runtime.
const ortDist = dirname(require.resolve('onnxruntime-web'))

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src'), '@mediapipe-wasm': mediapipeWasm, '@ort-dist': ortDist } },
    plugins: [react()],
    worker: { format: 'es' },
    // Same isolation headers as the packaged app (vanta-app://) so AI runs multi-threaded in dev too.
    server: { headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }
  }
})
