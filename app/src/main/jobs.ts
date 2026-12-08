// A tiny job queue. On a dual-core Mac we never run two heavy jobs (proxy encode, transcription,
// AI inference, export) at the same time — they would just fight for the same two cores and RAM.
import { EventEmitter } from 'node:events'
import type { JobInfo } from '@shared/ipc'

type Work = (ctx: { signal: AbortSignal; progress: (p: number, detail?: string) => void }) => Promise<unknown>

interface Job extends JobInfo {
  work: Work
  controller: AbortController
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}

class Lane {
  private queue: Job[] = []
  private running = 0
  constructor(
    private concurrency: number,
    private emitter: EventEmitter
  ) {}

  push(job: Job): void {
    this.queue.push(job)
    this.pump()
  }

  cancel(id: string): boolean {
    const i = this.queue.findIndex((j) => j.id === id)
    if (i >= 0) {
      const [j] = this.queue.splice(i, 1)
      j.status = 'cancelled'
      this.emitter.emit('update', publicInfo(j))
      j.reject(new Error('Cancelled'))
      return true
    }
    return false
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift()!
      this.running++
      job.status = 'running'
      this.emitter.emit('update', publicInfo(job))
      let lastEmit = 0
      job
        .work({
          signal: job.controller.signal,
          progress: (p, detail) => {
            job.progress = p
            if (detail) job.detail = detail
            const now = Date.now()
            if (now - lastEmit > 150 || p >= 1) {
              lastEmit = now
              this.emitter.emit('update', publicInfo(job))
            }
          }
        })
        .then(
          (v) => {
            job.status = 'done'
            job.progress = 1
            job.resolve(v)
          },
          (e: unknown) => {
            job.status = job.controller.signal.aborted ? 'cancelled' : 'failed'
            job.error = e instanceof Error ? e.message : String(e)
            job.reject(e)
          }
        )
        .finally(() => {
          this.emitter.emit('update', publicInfo(job))
          this.running--
          this.pump()
        })
    }
  }
}

const publicInfo = (j: Job): JobInfo => ({ id: j.id, kind: j.kind, title: j.title, status: j.status, progress: j.progress, detail: j.detail, error: j.error })

export class JobManager extends EventEmitter {
  /** Encoding, transcription, AI: one at a time. */
  private heavy = new Lane(1, this)
  /** Thumbnails / waveforms: cheap, but still serialised. */
  private light = new Lane(1, this)
  private jobs = new Map<string, Job>()
  private seq = 0

  add<T>(kind: string, title: string, work: Work, lane: 'heavy' | 'light' = 'heavy'): { id: string; promise: Promise<T> } {
    const id = `job${++this.seq}`
    let resolve!: (v: unknown) => void
    let reject!: (e: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res as (v: unknown) => void
      reject = rej
    })
    promise.catch(() => undefined) // callers may ignore background failures
    const job: Job = { id, kind, title, status: 'queued', progress: 0, work, controller: new AbortController(), resolve, reject }
    this.jobs.set(id, job)
    this.emit('update', publicInfo(job))
    ;(lane === 'heavy' ? this.heavy : this.light).push(job)
    return { id, promise }
  }

  cancel(id: string): void {
    const j = this.jobs.get(id)
    if (!j) return
    if (!this.heavy.cancel(id) && !this.light.cancel(id)) j.controller.abort()
  }
}
