// Post copy from the transcript: hashtags and hook lines picked from what was actually said.
import { keywordKind } from './emphasis'
import type { TimelineWord } from './timeline'

const clean = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Most-mentioned meaningful words as hashtags, plus the platform's broad tags. */
export function hashtags(words: TimelineWord[], max = 8): string[] {
  const counts = new Map<string, number>()
  for (const w of words) {
    if (w.filler) continue
    const k = keywordKind(w.text)
    const c = clean(w.text)
    if (!k || k === 'number' || c.length < 4) continue
    // Fold simple plurals together.
    const key = c.endsWith('s') && counts.has(c.slice(0, -1)) ? c.slice(0, -1) : c
    counts.set(key, (counts.get(key) ?? 0) + (k === 'content' ? 1.5 : 1))
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, Math.max(0, max - 2)).map(([w]) => `#${w}`)
  return [...top, '#reels', '#fyp'].slice(0, max)
}

/** Sentences of the transcript, with timeline start. */
export function transcriptSentences(words: TimelineWord[]): { t: number; text: string }[] {
  const out: { t: number; text: string }[] = []
  let cur: TimelineWord[] = []
  for (const w of words) {
    if (w.filler) continue
    cur.push(w)
    if (/[.!?…]["”']?$/.test(w.text) || cur.length > 24) {
      out.push({ t: cur[0].tStart, text: cur.map((x) => x.text).join(' ') })
      cur = []
    }
  }
  if (cur.length) out.push({ t: cur[0].tStart, text: cur.map((x) => x.text).join(' ') })
  return out
}

/** Prompt for the local model: a short brief keeps it fast. */
export function writerPrompt(words: TimelineWord[]): string {
  let text = transcriptSentences(words).map((s) => s.text).join(' ')
  if (text.length > 900) text = `${text.slice(0, 900)}…`
  return `Video transcript: "${text}"\n\nWrite copy for posting this as an Instagram Reel / TikTok:\nTITLE: (max 8 words)\nHOOK 1: (first on-screen line, max 10 words)\nHOOK 2:\nHOOK 3:\nCAPTION: (one or two sentences)\nHASHTAGS: (8 hashtags)`
}

export interface PostCopy {
  title?: string
  hooks: string[]
  caption?: string
  hashtags: string[]
}

export function parseCopy(raw: string): PostCopy {
  const out: PostCopy = { hooks: [], hashtags: [] }
  const strip = (s: string): string => s.trim().replace(/^["“']+|["”']+$/g, '').trim()
  for (const line of raw.split('\n')) {
    const m = /^\s*(TITLE|HOOK\s*\d?|CAPTION|HASHTAGS)\s*[:：-]\s*(.+)$/i.exec(line)
    if (!m) continue
    const key = m[1].toUpperCase()
    const val = strip(m[2])
    if (!val) continue
    if (key === 'TITLE') out.title ??= val
    else if (key.startsWith('HOOK')) out.hooks.push(val)
    else if (key === 'CAPTION') out.caption ??= val
    else out.hashtags.push(...(val.match(/#?[\p{L}\p{N}_]+/gu) ?? []).map((h) => (h.startsWith('#') ? h : `#${h}`)))
  }
  out.hashtags = [...new Set(out.hashtags.map((h) => h.toLowerCase()))].slice(0, 12)
  out.hooks = out.hooks.slice(0, 3)
  return out
}

/** "<x> - reel 1.mp4" → "<x> - reel N.mp4"; any other name gets " N" before the extension. */
export function reelPath(first: string, n: number): string {
  if (n === 1) return first
  return /reel 1(\.\w+)$/.test(first) ? first.replace(/reel 1(\.\w+)$/, `reel ${n}$1`) : first.replace(/(\.\w+)?$/, (ext) => ` ${n}${ext}`)
}
