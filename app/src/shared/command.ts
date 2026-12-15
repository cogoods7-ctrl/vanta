// Fast path for chat editing: understands the common requests directly, instantly and offline,
// so the language model only runs for unusual phrasing. Returns null when unsure.
import type { EditOp } from './ops'

export interface CommandContext {
  duration: number
  playhead: number
  /** Transcript words on the timeline, for "cut where they say …". */
  words?: { text: string; tStart: number; tEnd: number }[]
}

const norm = (w: string): string => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')

/** Find a spoken phrase in the transcript (exact word sequence, else best fuzzy window). */
export function findPhrase(words: NonNullable<CommandContext['words']>, phrase: string): { start: number; end: number } | null {
  const want = phrase.split(/\s+/).map(norm).filter(Boolean)
  if (!want.length || !words.length) return null
  const have = words.map((w) => norm(w.text))
  let best = { score: 0, i: -1 }
  for (let i = 0; i + want.length <= have.length; i++) {
    let hit = 0
    for (let k = 0; k < want.length; k++) if (have[i + k] === want[k]) hit++
    if (hit > best.score) best = { score: hit, i }
    if (hit === want.length) break
  }
  if (best.i < 0 || best.score / want.length < 0.6) return null
  return { start: words[best.i].tStart, end: words[best.i + want.length - 1].tEnd }
}

const NUM_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, half: 0.5
}

/** "1:23", "1:02.5", "12s", "12 seconds", "2 min", "two seconds", "1.5" → seconds */
export function parseTime(s: string): number | null {
  const t = s.trim().toLowerCase()
  let m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(t)
  if (m) return Number(m[1]) * 60 + Number(m[2])
  m = /^(\d+(?:\.\d+)?|[a-z]+)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)?$/.exec(t)
  if (!m) return null
  const n = /^\d/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]]
  if (n === undefined || Number.isNaN(n)) return null
  const u = m[2] ?? 's'
  if (u.startsWith('ms') || u.startsWith('milli')) return n / 1000
  if (u === 'm' || u.startsWith('min')) return n * 60
  return n
}

const TIME = String.raw`(\d+:\d{1,2}(?:\.\d+)?|(?:\d+(?:\.\d+)?|[a-z]+)\s*(?:ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)?)`

/** First explicit duration of at least 5s ("15 seconds", "1 min", "thirty seconds"). */
function firstDuration(t: string): number | null {
  for (const mm of t.matchAll(new RegExp(String.raw`\b${TIME}`, 'g'))) {
    const v = parseTime(mm[1])
    if (v !== null && v >= 5 && /\d|seconds?|secs?|min/.test(mm[0])) return v
  }
  return null
}

interface Span {
  start: number
  end: number
}

/** Find a time span in the text: first/last N seconds, from A to B, between A and B, after/before X. */
function findSpan(t: string, ctx: CommandContext): Span | null {
  const D = ctx.duration
  let m = new RegExp(String.raw`\b(?:first|opening|beginning|start|intro)\s+${TIME}`).exec(t) ?? new RegExp(String.raw`\b${TIME}\s+(?:from|at|of)\s+the\s+(?:start|beginning)`).exec(t)
  if (m) {
    const n = parseTime(m[1])
    if (n !== null) return { start: 0, end: Math.min(D, n) }
  }
  m = new RegExp(String.raw`\b(?:last|final|ending)\s+${TIME}`).exec(t) ?? new RegExp(String.raw`\b${TIME}\s+(?:from|at|of)\s+the\s+end`).exec(t)
  if (m) {
    const n = parseTime(m[1])
    if (n !== null) return { start: Math.max(0, D - n), end: D }
  }
  m = new RegExp(String.raw`\b(?:from|between)\s+${TIME}\s+(?:to|and|until|till|-|–)\s+${TIME}`).exec(t) ?? new RegExp(String.raw`\b${TIME}\s*(?:-|–|to)\s*${TIME}\b`).exec(t)
  if (m) {
    const a = parseTime(m[1])
    const b = parseTime(m[2])
    if (a !== null && b !== null && b > a) return { start: a, end: Math.min(D, b) }
  }
  m = new RegExp(String.raw`\b(?:after|from)\s+${TIME}`).exec(t)
  if (m) {
    const a = parseTime(m[1])
    if (a !== null) return { start: a, end: D }
  }
  m = new RegExp(String.raw`\b(?:before|until|up to)\s+${TIME}`).exec(t)
  if (m) {
    const b = parseTime(m[1])
    if (b !== null) return { start: 0, end: Math.min(D, b) }
  }
  return null
}

const has = (t: string, re: RegExp): boolean => re.test(t)

function parseClause(raw: string, original: string, ctx: CommandContext): EditOp[] | null {
  const t = raw.toLowerCase().replace(/[!?.]+$/, '').trim()
  if (!t) return []
  const D = ctx.duration

  // Cut by what is said: cut where he says "ask not" / remove the part where they say thank you
  const said = /\b(?:cut|remove|delete|lose|drop|get rid of|take out|skip)\b.*?\b(?:where|when)\s+(?:he|she|they|i|we|you|it)\s+(?:says?|said|talks? about|mentions?)\s+["“'‘]?(.+?)["”'’]?$/i.exec(original.trim().replace(/[!?.]+$/, ''))
    ?? /\b(?:cut|remove|delete|lose|drop)\s+(?:the\s+)?(?:words?|line|bit|part|phrase)?\s*["“]([^"”]+)["”]/i.exec(original)
  if (said && ctx.words?.length) {
    const r = findPhrase(ctx.words, said[1])
    if (r) return [{ op: 'cut', start: r.start, end: r.end }]
  }
  if (has(t, /\b(punch[- ]?ins|punch[- ]?in zooms?|zoom (ins|cuts)|jump zooms?|zooms? on (key|important)|dynamic zooms?|auto[- ]?zooms?)\b/)) return [{ op: 'punch_ins' }]
  if (/\bzoom(ed)?\s*(in|closer)?\b|\bpunch in\b|\bcrop in\b/.test(t)) {
    if (/\bzoom(ed)?\s*out\b|\breset zoom\b/.test(t)) return [{ op: 'zoom', scale: 1 }]
    const pct = /(\d+)\s*%/.exec(t)
    return [{ op: 'zoom', scale: pct ? Math.min(3, Math.max(1, Number(pct[1]) / 100)) : 1.2 }]
  }

  // Text overlays: add text "Hello" / title saying 'Wait for it'
  const quoted = /["“”'‘’]([^"“”'‘’]{1,120})["“”'‘’]/.exec(original)
  if (quoted && has(t, /\b(text|title|caption|label|hook|say|saying|write|overlay)\b/)) {
    const span = findSpan(t.replace(quoted[0].toLowerCase(), ''), ctx)
    const position = has(t, /\btop\b/) ? 'top' : has(t, /\b(bottom|lower)\b/) ? 'bottom' : 'center'
    const start = span?.start ?? (has(t, /\b(end|outro)\b/) ? Math.max(0, D - 3) : has(t, /\b(here|now|playhead)\b/) ? ctx.playhead : 0)
    const end = span?.end ?? Math.min(D, start + 3)
    return [{ op: 'add_text', text: quoted[1].trim(), start, end, position }]
  }

  if (has(t, /\b(silence|silences|pauses?|dead air|gaps?|quiet parts?)\b/) && has(t, /\b(remove|cut|delete|trim|get rid|tighten|kill|drop)\b/))
    return [{ op: 'remove_silences' }]
  if (has(t, /\b(tighten|jump ?cut)\b/) && !findSpan(t, ctx)) return [{ op: 'remove_silences' }]
  if (has(t, /\b(fillers?|filler words|ums?|uhs?|umms?|stutters?)\b/) && has(t, /\b(remove|cut|delete|trim|get rid|clean|drop|lose|skip)\b/))
    return [{ op: 'remove_fillers' }]
  if (has(t, /\b(transcribe|transcript)\b/) && !has(t, /\btranslat/)) return [{ op: 'transcribe' }]
  if (has(t, /\bemojis?\b/) && !has(t, /\b(remove|delete|no)\b/)) return [{ op: 'auto_emoji' }]
  if (has(t, /\b(beat|beats|rhythm|tempo)\b/) && has(t, /\b(cut|cuts|sync|snap|match|edit|line up|on)\b/)) return [{ op: 'beat_sync' }]
  if (has(t, /\btranslat\w*\b/) || (has(t, /\benglish\b/) && has(t, /\b(captions?|subtitles?|subs)\b/))) return [{ op: 'translate' }]

  // Looks
  if (has(t, /\b(moody|dramatic|film look|filmic|cinematic|movie look|dark look)\b/))
    return [{ op: 'color', contrast: 1.25, saturation: 0.75, brightness: -0.05 }]
  if (has(t, /\b(vintage|retro|faded)\b/)) return [{ op: 'color', contrast: 0.85, saturation: 0.7, brightness: 0.05 }]
  if (has(t, /\b(shorter|shorten|condense)\b/) && has(t, /\b(best|good|interesting)\b/)) {
    return [{ op: 'find_highlights', seconds: Math.min(180, firstDuration(t) ?? 30) }]
  }

  // Highlights: "find the best 30 seconds", "make a 15s highlight"
  if (has(t, /\b(highlights?|best (part|bit|moment|section)s?|best \d|most (interesting|engaging)|clip it|viral)\b/) || /\bbest\s+\S+\s*(s|sec|seconds?)\b/.test(t)) {
    return [{ op: 'find_highlights', seconds: Math.min(180, firstDuration(t) ?? 30) }]
  }

  // Captions
  if (has(t, /\b(captions?|subtitles?|subs)\b/)) {
    if (has(t, /\b(off|remove|hide|disable|no|without|turn off|delete)\b/)) return [{ op: 'captions', enabled: false }]
    const preset = has(t, /karaoke/) ? 'karaoke' : has(t, /\b(clean|box|boxed)\b/) ? 'clean' : has(t, /\b(minimal|simple|subtle)\b/) ? 'minimal' : has(t, /\b(bold|pop|tiktok|viral|big)\b/) ? 'bold-pop' : undefined
    return [{ op: 'transcribe' }, { op: 'captions', enabled: true, ...(preset ? { preset } : {}) }]
  }

  // Aspect / format
  if (has(t, /\b(9[:x/ ]16|vertical|portrait|reels?|tiktok|shorts|story|stories)\b/) && has(t, /\b(make|convert|format|turn|change|set|switch|crop|resize|for|to)\b/))
    return [{ op: 'set_aspect', aspect: '9:16' }, { op: 'reframe', enabled: true }]
  if (has(t, /\b(1[:x/ ]1|square)\b/)) return [{ op: 'set_aspect', aspect: '1:1' }]
  if (has(t, /\b(4[:x/ ]5|feed post|portrait post)\b/)) return [{ op: 'set_aspect', aspect: '4:5' }]
  if (has(t, /\b(16[:x/ ]9|landscape|horizontal|widescreen|youtube)\b/)) return [{ op: 'set_aspect', aspect: '16:9' }]
  if (has(t, /\b(reframe|follow (the )?(face|speaker|person|subject)|keep (the )?(face|speaker) (in frame|centred|centered))\b/))
    return [{ op: 'reframe', enabled: !has(t, /\b(off|stop|disable|don'?t)\b/) }]

  // Fades
  if (has(t, /\bfade/)) {
    const m = new RegExp(String.raw`${TIME}`).exec(t.replace(/\bfade\s*(in|out)?\b/g, ''))
    const v = m ? parseTime(m[1]) : null
    const seconds = v !== null && v > 0 && v <= 5 ? v : 1
    const where = has(t, /\b(in|start|beginning)\b/) && has(t, /\b(out|end)\b/) ? 'both' : has(t, /\bfade[- ]?in\b|\b(start|beginning)\b/) ? 'in' : has(t, /\bfade[- ]?out\b|\bend\b/) ? 'out' : 'both'
    return [{ op: 'fade', where, seconds }]
  }

  // Volume
  if (has(t, /\b(mute|volume|louder|quieter|softer|turn (it )?(up|down)|unmute)\b/)) {
    const target = has(t, /\b(music|song|track|background|bgm)\b/) ? 'music' : has(t, /\b(voice|speech|video|clip|main|dialog(ue)?)\b/) ? 'main' : 'all'
    const pct = /(\d+(?:\.\d+)?)\s*%/.exec(t)
    let volume = pct ? Number(pct[1]) / 100 : has(t, /\bunmute\b/) ? 1 : has(t, /\bmute\b/) ? 0 : has(t, /\b(louder|up|boost)\b/) ? 1.5 : has(t, /\b(quieter|softer|down|lower)\b/) ? 0.4 : NaN
    if (Number.isNaN(volume)) return null
    volume = Math.min(2, Math.max(0, volume))
    return [{ op: 'set_volume', target, volume }]
  }

  // Speed
  const speedM = /(\d+(?:\.\d+)?)\s*(?:x|×|times)\b/.exec(t)
  if (has(t, /\b(speed|faster|slower|slow[- ]?mo(tion)?|timelapse|fast forward)\b/) || (speedM && has(t, /\b(play|make|set|at)\b/))) {
    let speed = speedM ? Number(speedM[1]) : has(t, /\b(slow[- ]?mo(tion)?|slower|slow down)\b/) ? 0.5 : has(t, /\b(timelapse)\b/) ? 4 : has(t, /\b(faster|speed up|fast forward)\b/) ? 1.5 : NaN
    if (Number.isNaN(speed)) return null
    if (has(t, /\bslow/) && speed > 1) speed = 1 / speed
    const span = findSpan(t.replace(/(\d+(?:\.\d+)?)\s*(x|×|times)\b/, ''), ctx) ?? { start: 0, end: D }
    return [{ op: 'set_speed', start: span.start, end: span.end, speed: Math.min(4, Math.max(0.25, speed)) }]
  }

  // Colour
  if (has(t, /\b(black and white|b&w|b\/w|grayscale|greyscale|monochrome)\b/)) return [{ op: 'color', saturation: 0 }]
  if (has(t, /\b(brighter|brighten|lighten|darker|darken|contrast|saturat|vibrant|vivid|punchy|pop|muted colou?rs|desaturate|colou?r grade|warmer|warm|cinematic)\w*/)) {
    const o: { op: 'color'; brightness?: number; contrast?: number; saturation?: number } = { op: 'color' }
    if (has(t, /\b(brighter|brighten|lighten)\b/)) o.brightness = 0.12
    if (has(t, /\b(darker|darken)\b/)) o.brightness = -0.12
    if (has(t, /\b(more contrast|contrastier|punchy|pop|cinematic)\b/)) o.contrast = 1.2
    if (has(t, /\bless contrast|flatter\b/)) o.contrast = 0.85
    if (has(t, /\b(warmer|warm)\b/)) {
      o.saturation = 1.15
      o.brightness = 0.04
    }
    if (has(t, /\b(saturat\w*|vibrant|vivid|punchy|pop)\b/) && !has(t, /\b(de|less|lower)\s?saturat/)) o.saturation = 1.35
    if (has(t, /\b(desaturat\w*|less saturat\w*|muted colou?rs|cinematic)\b/)) o.saturation = 0.8
    return Object.keys(o).length > 1 ? [o] : null
  }

  // Split
  if (has(t, /\bsplit\b/)) {
    const m = new RegExp(String.raw`\bat\s+${TIME}`).exec(t)
    const at = m ? parseTime(m[1]) : has(t, /\b(here|playhead|now)\b/) ? ctx.playhead : null
    return at !== null ? [{ op: 'split', time: at }] : null
  }

  // Keep only
  if (has(t, /\b(keep only|only keep|just keep|keep just|trim (it )?to|shorten (it )?to|cut (it )?down to|make it)\b/)) {
    const span = findSpan(t, ctx)
    if (span) return [{ op: 'keep_only', ranges: [span] }]
    const m = new RegExp(String.raw`\b(?:to|keep only|only keep|just keep)\s+(?:the\s+)?(?:first\s+)?${TIME}`).exec(t)
    const v = m ? parseTime(m[1]) : null
    if (v !== null && v > 0 && /\d|seconds?|min/.test(m![0])) return [{ op: 'keep_only', ranges: [{ start: 0, end: Math.min(D, v) }] }]
  }

  // Cuts
  if (has(t, /\b(cut|remove|delete|trim|drop|get rid of|lose|chop|skip)\b/)) {
    const span = findSpan(t, ctx)
    if (span && span.end - span.start > 0.01) return [{ op: 'cut', start: span.start, end: span.end }]
  }
  return null
}

/** Parse a whole message, which may chain several requests ("cut the first 2s and add captions"). */
export function parseCommand(message: string, ctx: CommandContext): EditOp[] | null {
  // Whole-message intents that commas would otherwise split apart.
  const whole = message.toLowerCase()
  if (/\b(shorter|shorten|condense)\b/.test(whole) && /\b(best|good|interesting)\b/.test(whole)) return parseClause(whole.replace(/[,;]/g, ' '), message, ctx)
  const parts = message.split(/\s*(?:,|;|\bthen\b|\band then\b|\balso\b|\band\b(?=\s+(?:add|cut|remove|make|turn|set|mute|fade|speed|slow|keep|trim|split|find|delete|put|change|convert|caption|transcribe|reframe|brighten|darken)\b))\s*/i)
  const ops: EditOp[] = []
  for (const p of parts) {
    if (!p.trim()) continue
    const r = parseClause(p, p, ctx)
    if (r === null) return null
    ops.push(...r)
  }
  // De-duplicate repeated transcribe requests.
  const seen = new Set<string>()
  const out = ops.filter((o) => (o.op === 'transcribe' ? !seen.has('t') && seen.add('t') : true))
  return out.length ? out : null
}
