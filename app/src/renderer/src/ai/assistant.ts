// Chat editing. Common requests are understood instantly by the rule-based parser; anything else goes
// to a small language model running on this Mac (Qwen2.5 0.5B via WebAssembly), whose JSON is
// validated before it can touch the project.
import { parseCommand } from '@shared/command'
import { findHighlights, type Highlight } from '@shared/highlights'
import { findAsset, projectDuration, type Project } from '@shared/model'
import { type EditOp, applyOps } from '@shared/ops'
import { timelineWords } from '@shared/timeline'
import { useStore } from '../store'
import { callWorker } from './client'
import { LLM_MODEL } from './models'
import { removeFillers, removeSilences } from './tools'
import { transcribeProject, translateProject } from './transcribe'
import { autoEmoji, punchIns, snapToBeats } from './autoedit'
import { DEFAULT_PUNCH } from '@shared/autoedit'
import { runLocalJob } from '../localJobs'

const S = useStore.getState

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  ops?: EditOp[]
  highlights?: Highlight[]
  source?: 'parser' | 'model'
  /** Suggested edits not applied yet. */
  pending?: boolean
  error?: boolean
}

export const LLM_FILES = ['onnx/model_q4.onnx', 'tokenizer.json', 'config.json']

const fmt = (t: number): string => (t < 60 ? `${t.toFixed(1)} seconds` : `${Math.floor(t / 60)} min ${Math.round(t % 60)} s`)

/** Compact description of the project for the model: prompt length is what makes it slow. */
export function projectContext(p: Project): string {
  const lines = [`Length ${projectDuration(p).toFixed(1)}s.`]
  const words = timelineWords(p)
  if (words.length) {
    const out: string[] = []
    let line = ''
    let t0 = 0
    for (const w of words) {
      if (!line) t0 = w.tStart
      line += (line ? ' ' : '') + w.text
      if (/[.!?,]$/.test(w.text) || line.length > 60) {
        out.push(`[${t0.toFixed(1)}s] ${line}`)
        line = ''
      }
    }
    if (line) out.push(`[${t0.toFixed(1)}s] ${line}`)
    let text = out.join('\n')
    if (text.length > 700) text = `${text.slice(0, 700)}\n…`
    lines.push(`Transcript:\n${text}`)
  }
  return lines.join('\n')
}

// The model rewrites free-form requests into the plain commands the parser understands; it never
// produces edits directly, so whatever it says is checked by the same code as typed commands.
const SYSTEM = `Rewrite video-editing requests as editor commands, one per line. Commands:
cut from As to Bs | cut where they say "exact words" | keep only from As to Bs | split at Ts
add text "words" at the top/center/bottom from As to Bs | speed 2x from As to Bs | slow motion from As to Bs
set music volume to N% | fade in N seconds | fade out N seconds | zoom in 120%
make it vertical/square/4:5/16:9 | add bold/clean/karaoke/minimal captions | captions off
brighter | darker | warmer | more contrast | more saturated | black and white
reframe on | remove pauses | remove filler words | find the best N seconds
add punch-in zooms | add emoji | cut to the beat | translate to english
For questions or anything else write: ANSWER: short reply`

const EXAMPLES: { role: 'user' | 'assistant'; content: string }[] = [
  { role: 'user', content: 'Length 20.0s.\nTranscript:\n[0.0s] Hi everyone\n[1.5s] today we bake bread.\n\nput "Bread 101" big at the bottom for three secs and lose the hello' },
  { role: 'assistant', content: 'add text "Bread 101" at the bottom from 0s to 3s\ncut where they say "Hi everyone"' },
  { role: 'user', content: 'Length 20.0s.\n\nis this good for tiktok?' },
  { role: 'assistant', content: 'ANSWER: Yes, 20 seconds is a strong length for TikTok.' }
]

/** Answers that don't need a model. */
function answerLocally(msg: string, p: Project): string | null {
  const t = msg.toLowerCase()
  const d = projectDuration(p)
  if (/\b(how long|length|duration|how many seconds)\b/.test(t) && /\?|^(how|what)/.test(t.trim()))
    return d ? `It's ${fmt(d)} long.${d > 90 ? ' Reels and TikToks over 90 seconds get less reach — try “find the best 30 seconds”.' : ''}` : 'The timeline is empty.'
  if (/^(hi|hey|hello|yo|thanks|thank you)\b/.test(t.trim())) return 'Hi! Tell me an edit — e.g. “remove the pauses and add bold captions”.'
  if (/\b(what can you do|help|commands)\b/.test(t))
    return 'I can cut by time or by what’s said, remove pauses and filler words, add captions and text, change speed, volume, fades, colour and format, reframe to vertical, zoom, and find highlights.'
  return null
}

/** Merge colour ops so contradictory model lines don't cancel out (first value of each setting wins). */
function tidy(ops: EditOp[]): EditOp[] {
  const out: EditOp[] = []
  let color: Extract<EditOp, { op: 'color' }> | null = null
  for (const o of ops) {
    if (o.op !== 'color') {
      out.push(o)
      continue
    }
    if (!color) {
      color = { ...o }
      out.push(color)
    } else {
      color.brightness ??= o.brightness
      color.contrast ??= o.contrast
      color.saturation ??= o.saturation
    }
  }
  return out
}

export async function ask(message: string, history: ChatMessage[]): Promise<ChatMessage> {
  const st = S()
  const p = st.project
  const local = answerLocally(message, p)
  if (local) return { role: 'assistant', text: local, ops: [], source: 'parser' }
  const ctx = { duration: projectDuration(p), playhead: st.playhead, words: timelineWords(p) }
  const fast = parseCommand(message, ctx)
  if (fast) return { role: 'assistant', text: 'Done.', ops: fast, source: 'parser' }

  const downloaded = await window.vanta.modelDownloaded(LLM_MODEL.repo, LLM_FILES)
  void history
  const messages = [{ role: 'system' as const, content: SYSTEM }, ...EXAMPLES, { role: 'user' as const, content: `${projectContext(p)}\n\n${message}` }]
  const raw = await runLocalJob('chat', downloaded ? 'Thinking…' : `Downloading chat model (${(LLM_MODEL.sizeMB / 1000).toFixed(1)} GB, once)`, ({ progress }) =>
    callWorker<string>({ type: 'generate', messages, maxTokens: 70 }, progress)
  )
  const ops: EditOp[] = []
  const answers: string[] = []
  for (const line of [...new Set(raw.split('\n').map((l) => l.trim().replace(/^[-*•\d.)\s]+/, '')).filter(Boolean))].slice(0, 6)) {
    const ans = /^answer:\s*(.+)$/i.exec(line)
    if (ans) {
      answers.push(ans[1])
      continue
    }
    const r = parseCommand(line, ctx)
    if (r) ops.push(...r)
  }
  const clean = tidy(ops)
  // Model suggestions wait for the user to apply them (small models can misread a request).
  if (clean.length) return { role: 'assistant', text: answers[0] ?? 'Here’s what I’d do:', ops: clean, source: 'model', pending: true }
  if (answers.length) return { role: 'assistant', text: answers.join(' '), ops: [], source: 'model' }
  return {
    role: 'assistant',
    text: 'I couldn’t turn that into an edit. Try something like “cut from 0:04 to 0:07”, “remove the pauses” or “add bold captions”.',
    ops: [],
    source: 'model'
  }
}

/** Mean loudness of the words in a timeline range, relative to the whole transcript (0..1). */
function energyFn(p: Project): (t0: number, t1: number) => number {
  const words = timelineWords(p)
  const level = words.map((w) => {
    const a = findAsset(p, w.assetId)
    const wf = a?.waveform
    if (!wf?.length) return 0
    const pps = a?.peaksPerSecond ?? 50
    let s = 0
    let n = 0
    for (let i = Math.floor(w.start * pps); i <= Math.ceil(w.end * pps) && i < wf.length; i++) {
      s += wf[Math.max(0, i)]
      n++
    }
    return n ? s / n : 0
  })
  const mean = level.reduce((a, b) => a + b, 0) / Math.max(1, level.length) || 1
  return (t0, t1) => {
    let s = 0
    let n = 0
    words.forEach((w, i) => {
      if (w.tStart >= t0 && w.tEnd <= t1) {
        s += level[i]
        n++
      }
    })
    return n ? Math.max(0, Math.min(1, (s / n / mean - 0.8) / 0.6)) : 0
  }
}

export async function highlights(seconds: number, max = 5): Promise<Highlight[]> {
  if (!timelineWords(S().project).length) await transcribeProject()
  const p = S().project
  return findHighlights(timelineWords(p), { seconds, energy: energyFn(p), max })
}

/** Apply a list of ops: instant edits as one undo step, then analysis actions in order. */
export async function runOps(ops: EditOp[]): Promise<Highlight[] | undefined> {
  const { pending } = applyOps(S().project, ops)
  const sync = ops.filter((o) => !pending.includes(o as never))
  // Transcribe first when captions were asked for, so they appear straight away.
  for (const a of pending) if (a.op === 'transcribe' && !S().project.assets.some((x) => x.transcript)) await transcribeProject()
  if (sync.length) S().commit((p) => applyOps(p, sync).project)
  let found: Highlight[] | undefined
  for (const a of pending) {
    if (a.op === 'remove_silences') await removeSilences()
    else if (a.op === 'remove_fillers') await removeFillers()
    else if (a.op === 'find_highlights') found = await highlights(a.seconds)
    else if (a.op === 'punch_ins') await punchIns(DEFAULT_PUNCH)
    else if (a.op === 'auto_emoji') await autoEmoji()
    else if (a.op === 'beat_sync') await snapToBeats()
    else if (a.op === 'translate') await translateProject()
  }
  return found
}
