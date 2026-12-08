// Highlight finder: scores sentence-aligned windows of the transcript for "reel-worthiness" using
// cheap, explainable signals (hooks, questions, numbers, energy, pace, completeness). Runs instantly.
import type { TimelineWord } from './timeline'

export interface Highlight {
  start: number
  end: number
  title: string
  score: number
  reasons: string[]
}

export interface HighlightOptions {
  /** Target length in seconds. */
  seconds: number
  /** Optional loudness lookup (0..1) for a timeline time range. */
  energy?: (t0: number, t1: number) => number
  max?: number
}

const HOOKS = [
  'secret', 'mistake', 'never', 'always', 'nobody', 'everyone', 'truth', 'actually', 'crazy', 'insane', 'best', 'worst',
  'how to', 'why', 'stop', 'don\'t', 'need to', 'you should', 'the reason', 'here\'s', 'here is', 'the problem', 'biggest',
  'tip', 'hack', 'trick', 'lesson', 'learned', 'changed', 'wish i', 'favorite', 'favourite', 'important', 'imagine', 'story',
  'first', 'finally', 'money', 'free', 'hate', 'love', 'wrong', 'right', 'ask'
]

interface Sentence {
  i0: number
  i1: number
  start: number
  end: number
  text: string
}

function split(words: TimelineWord[], i0: number, i1: number, boundary: RegExp, maxLen: number): Sentence[] {
  const out: Sentence[] = []
  let a = i0
  for (let i = i0; i <= i1; i++) {
    const w = words[i]
    const next = i < i1 ? words[i + 1] : undefined
    const gap = next ? next.tStart - w.tEnd : Infinity
    // Force a break when a piece gets too long even without punctuation.
    const tooLong = next && next.tEnd - words[a].tStart > maxLen && i > a
    if (boundary.test(w.text) || gap > 0.9 || !next || tooLong) {
      const list = words.slice(a, i + 1)
      out.push({ i0: a, i1: i, start: list[0].tStart, end: w.tEnd, text: list.filter((x) => !x.filler).map((x) => x.text).join(' ') })
      a = i + 1
    }
  }
  return out
}

/** Sentences; ones too long for the target are split at commas, then into even chunks. */
function sentences(words: TimelineWord[], maxLen: number): Sentence[] {
  const out: Sentence[] = []
  for (const s of split(words, 0, words.length - 1, /[.!?…]["”']?$/, Infinity)) {
    if (s.end - s.start <= maxLen) out.push(s)
    else out.push(...split(words, s.i0, s.i1, /[,;:—–]["”']?$/, maxLen))
  }
  return out
}

function scoreText(text: string): { score: number; reasons: string[] } {
  const t = ` ${text.toLowerCase()} `
  const reasons: string[] = []
  let s = 0
  const hooks = HOOKS.filter((h) => t.includes(` ${h}`))
  if (hooks.length) {
    s += Math.min(3, hooks.length) * 0.6
    reasons.push(`hook words (${hooks.slice(0, 3).join(', ')})`)
  }
  const q = (text.match(/\?/g) ?? []).length
  if (q) {
    s += Math.min(2, q) * 0.5
    reasons.push('asks a question')
  }
  if (/\b\d+(\.\d+)?\b|%|\$/.test(text)) {
    s += 0.5
    reasons.push('specific numbers')
  }
  const you = (t.match(/\byou(r|'re)?\b/g) ?? []).length
  if (you >= 2) {
    s += 0.4
    reasons.push('talks to the viewer')
  }
  if (/!/.test(text)) s += 0.3
  return { score: s, reasons }
}

/** Return the best non-overlapping windows close to the target length, best first. */
export function findHighlights(words: TimelineWord[], o: HighlightOptions): Highlight[] {
  const target = Math.max(5, o.seconds)
  const sents = sentences(words, target * 1.35)
  if (!sents.length) return []
  const cands: Highlight[] = []
  for (let a = 0; a < sents.length; a++) {
    let text = ''
    for (let b = a; b < sents.length; b++) {
      text += (text ? ' ' : '') + sents[b].text
      const start = sents[a].start
      const end = sents[b].end
      const len = end - start
      if (len < target * 0.6) continue
      if (len > target * 1.35) break
      const list = words.slice(sents[a].i0, sents[b].i1 + 1)
      const spoken = list.filter((w) => !w.filler)
      const fillers = list.length - spoken.length
      const wps = spoken.length / Math.max(1, len)
      const { score: ts, reasons } = scoreText(text)
      let score = ts
      // Pace: lively speech (2.3–3.8 words/s) beats slow rambling.
      score += Math.max(0, 1 - Math.abs(wps - 3) / 1.5)
      if (wps > 2.6) reasons.push('fast pace')
      // Strong opening line: the first sentence alone carries a hook or question.
      const first = scoreText(sents[a].text)
      if (first.score > 0.5) {
        score += 0.8
        reasons.unshift('strong opening line')
      }
      score -= fillers * 0.15
      // Closeness to the requested length.
      score -= Math.abs(len - target) / target
      if (o.energy) {
        const e = o.energy(start, end)
        score += e * 1.2
        if (e > 0.6) reasons.push('high energy')
      }
      const title = sents[a].text.split(/\s+/).slice(0, 9).join(' ')
      cands.push({ start, end, title: title + (sents[a].text.split(/\s+/).length > 9 ? '…' : ''), score, reasons: [...new Set(reasons)] })
    }
  }
  cands.sort((x, y) => y.score - x.score)
  const picked: Highlight[] = []
  for (const c of cands) {
    if (picked.some((p) => c.start < p.end && c.end > p.start)) continue
    picked.push({ ...c, score: Math.round(c.score * 100) / 100 })
    if (picked.length >= (o.max ?? 5)) break
  }
  return picked
}
