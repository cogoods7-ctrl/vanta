// Promise wrapper around the AI worker.
import type { WorkerRequest, WorkerResponse } from './worker'

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; onProgress?: (p: number) => void }

let worker: Worker | null = null
const pending = new Map<number, Pending>()
let seq = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const m = e.data
      const p = pending.get(m.id)
      if (!p) return
      if (m.type === 'progress') p.onProgress?.(m.progress)
      else {
        pending.delete(m.id)
        if (m.type === 'result') p.resolve(m.result)
        else {
          p.reject(new Error(/alloc|out of memory|memory access/i.test(m.error) ? 'Not enough memory for this model — close other apps and try again.' : m.error))
          // A WebAssembly out-of-memory leaves the runtime unusable: start fresh next time.
          if (/alloc|memory|abort/i.test(m.error)) {
            worker?.terminate()
            worker = null
            for (const q of pending.values()) q.reject(new Error('AI engine restarted — please try again.'))
            pending.clear()
          }
        }
        if (worker) scheduleIdleUnload()
      }
    }
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'AI worker crashed'))
      pending.clear()
      worker?.terminate()
      worker = null
    }
  }
  if (idleTimer) clearTimeout(idleTimer)
  return worker
}

/** Free model memory after 2 idle minutes (8 GB machines need the RAM back for video). */
function scheduleIdleUnload(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (pending.size === 0 && worker) {
      worker.terminate()
      worker = null
    }
  }, 120_000)
}

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

export function callWorker<T>(req: DistOmit<WorkerRequest, 'id'>, onProgress?: (p: number) => void, transfer: Transferable[] = []): Promise<T> {
  const id = ++seq
  const w = getWorker()
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress })
    w.postMessage({ ...req, id }, transfer)
  })
}

export function terminateWorker(): void {
  worker?.terminate()
  worker = null
  for (const p of pending.values()) p.reject(new Error('Cancelled'))
  pending.clear()
}
