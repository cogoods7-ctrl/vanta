// Jobs that run in the renderer (AI worker tasks) shown in the same job tray as main-process jobs.
import { useStore } from './store'

const controllers = new Map<string, AbortController>()
let seq = 0

export async function runLocalJob<T>(
  kind: string,
  title: string,
  fn: (ctx: { signal: AbortSignal; progress: (p: number, detail?: string) => void }) => Promise<T>
): Promise<T> {
  const id = `local${++seq}`
  const ctrl = new AbortController()
  controllers.set(id, ctrl)
  const st = useStore.getState
  st().setJob({ id, kind, title, status: 'running', progress: 0 })
  let last = 0
  try {
    const r = await fn({
      signal: ctrl.signal,
      progress: (p, detail) => {
        const now = Date.now()
        if (now - last < 120 && p < 1) return
        last = now
        st().setJob({ id, kind, title, status: 'running', progress: p, detail })
      }
    })
    st().setJob({ id, kind, title, status: 'done', progress: 1 })
    return r
  } catch (e) {
    const cancelled = ctrl.signal.aborted
    st().setJob({ id, kind, title, status: cancelled ? 'cancelled' : 'failed', progress: 0, error: cancelled ? undefined : (e as Error).message })
    throw e
  } finally {
    controllers.delete(id)
  }
}

/** Returns true if the id was a local job. */
export function cancelLocalJob(id: string): boolean {
  const c = controllers.get(id)
  if (!c) return false
  c.abort()
  return true
}
