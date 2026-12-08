// Caption layout shared by the live preview (canvas) and the export (ASS subtitles via libass),
// so what you see while editing is what gets burned into the video.
import type { CaptionSettings, Clip, Project, TextStyle } from './model'
import { clipEnd } from './model'
import { type TimelineWord, timelineWords } from './timeline'

export interface CaptionWord {
  text: string
  /** Currently spoken word. */
  active: boolean
  /** Already spoken in this group. */
  spoken: boolean
}

export interface CaptionFrame {
  start: number
  end: number
  words: CaptionWord[]
}

/** Group words into on-screen phrases, then one frame per spoken word (for highlight styles). */
export function captionFrames(words: TimelineWord[], s: CaptionSettings): CaptionFrame[] {
  const visible = s.hideFillers ? words.filter((w) => !w.filler) : words
  const groups: TimelineWord[][] = []
  let cur: TimelineWord[] = []
  for (const w of visible) {
    const prev = cur[cur.length - 1]
    const sentenceEnd = prev && /[.!?]$/.test(prev.text)
    if (cur.length >= s.wordsPerLine || (prev && (w.tStart - prev.tEnd > 0.6 || sentenceEnd))) {
      groups.push(cur)
      cur = []
    }
    cur.push(w)
  }
  if (cur.length) groups.push(cur)

  const frames: CaptionFrame[] = []
  groups.forEach((g, gi) => {
    const next = groups[gi + 1]
    const groupEnd = next && next[0].tStart - g[g.length - 1].tEnd < 0.4 ? next[0].tStart : g[g.length - 1].tEnd + 0.15
    const fmt = (t: string): string => (s.uppercase ? t.toUpperCase() : t).replace(/^[,]+|[,]+$/g, '')
    const highlight = s.preset === 'bold-pop' || s.preset === 'karaoke'
    if (!highlight) {
      frames.push({ start: g[0].tStart, end: groupEnd, words: g.map((w) => ({ text: fmt(w.text), active: false, spoken: false })) })
      return
    }
    g.forEach((w, wi) => {
      const start = wi === 0 ? g[0].tStart : w.tStart
      const end = wi === g.length - 1 ? groupEnd : g[wi + 1].tStart
      if (end - start < 0.01) return
      frames.push({
        start,
        end,
        words: g.map((x, xi) => ({ text: fmt(x.text), active: xi === wi, spoken: xi <= wi }))
      })
    })
  })
  return frames
}

export function projectCaptionFrames(p: Project): CaptionFrame[] {
  if (!p.captions.enabled) return []
  return captionFrames(timelineWords(p), p.captions)
}

// ---------- ASS (Advanced SubStation Alpha) generation ----------

/** #rrggbb -> &HAABBGGRR (ASS colour, alpha 00 = opaque). */
export function assColor(hex: string, alpha = 0): string {
  const h = hex.replace('#', '').padEnd(6, '0')
  const r = h.slice(0, 2)
  const g = h.slice(2, 4)
  const b = h.slice(4, 6)
  return `&H${alpha.toString(16).padStart(2, '0')}${b}${g}${r}`.toUpperCase()
}

export function assTime(t: number): string {
  const cs = Math.max(0, Math.round(t * 100))
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}

const escapeAss = (t: string): string => t.replace(/\\/g, '\\\\').replace(/[{}]/g, '').replace(/\n/g, '\\N')

/** Font family name as registered by the bundled font files. */
export const FONT_FAMILIES: Record<string, string> = {
  Inter: 'Inter',
  Montserrat: 'Montserrat',
  Poppins: 'Poppins'
}

function textClipEvent(c: Clip, p: Project): string {
  const st: TextStyle = c.text!.style
  const { width: W, height: H } = p.settings
  const k = W / 1080
  const x = Math.round(W / 2 + c.transform.x * W)
  const y = Math.round(H / 2 + c.transform.y * H)
  const an = st.align === 'left' ? 4 : st.align === 'right' ? 6 : 5
  const tags = [
    `\\an${an}`,
    `\\pos(${x},${y})`,
    `\\fn${FONT_FAMILIES[st.font] ?? st.font}`,
    `\\fs${Math.round(st.size * k * c.transform.scale)}`,
    `\\b${st.bold ? 1 : 0}`,
    `\\1c${assColor(st.color)}`,
    `\\3c${assColor(st.background ?? st.stroke)}`,
    `\\bord${st.background ? Math.round(14 * k) : Math.round(st.strokeWidth * k)}`,
    c.transform.rotation ? `\\frz${-c.transform.rotation}` : '',
    c.fadeIn || c.fadeOut ? `\\fad(${Math.round(c.fadeIn * 1000)},${Math.round(c.fadeOut * 1000)})` : ''
  ].join('')
  const style = st.background ? 'Box' : 'Default'
  return `Dialogue: 1,${assTime(c.start)},${assTime(clipEnd(c))},${style},,0,0,0,,{${tags}}${escapeAss(c.text!.content)}`
}

function captionEvent(f: CaptionFrame, p: Project): string {
  const s = p.captions
  const { width: W, height: H } = p.settings
  const k = W / 1080
  const y = Math.round(H * s.position)
  const base = `{\\an5\\pos(${Math.round(W / 2)},${y})\\fn${FONT_FAMILIES[s.font] ?? s.font}\\fs${Math.round(s.size * k)}}`
  const parts = f.words.map((w) => {
    if (s.preset === 'bold-pop' && w.active)
      return `{\\1c${assColor(s.highlight)}\\fscx112\\fscy112}${escapeAss(w.text)}{\\1c${assColor(s.color)}\\fscx100\\fscy100}`
    if (s.preset === 'karaoke' && w.spoken) return `{\\1c${assColor(s.highlight)}}${escapeAss(w.text)}{\\1c${assColor(s.color)}}`
    return escapeAss(w.text)
  })
  const style = s.preset === 'clean' ? 'CapBox' : s.preset === 'minimal' ? 'CapMin' : 'Cap'
  return `Dialogue: 2,${assTime(f.start)},${assTime(f.end)},${style},,0,0,0,,${base}${parts.join(' ')}`
}

export function buildAss(p: Project): string {
  const { width: W, height: H } = p.settings
  const k = W / 1080
  const s = p.captions
  const textClips = p.clips.filter((c) => c.kind === 'text' && c.text && !p.tracks.find((t) => t.id === c.trackId)?.hidden)
  const frames = projectCaptionFrames(p)
  const bold = s.preset === 'minimal' ? 0 : -1
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Inter,${Math.round(72 * k)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${Math.round(4 * k)},0,5,${Math.round(60 * k)},${Math.round(60 * k)},0,1`,
    `Style: Box,Inter,${Math.round(72 * k)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,${Math.round(14 * k)},0,5,${Math.round(60 * k)},${Math.round(60 * k)},0,1`,
    `Style: Cap,${s.font},${Math.round(s.size * k)},${assColor(s.color)},${assColor(s.color)},${assColor(s.stroke)},&H80000000,${bold},0,0,0,100,100,0,0,1,${Math.round(6 * k)},${Math.round(2 * k)},5,${Math.round(80 * k)},${Math.round(80 * k)},0,1`,
    `Style: CapBox,${s.font},${Math.round(s.size * 0.8 * k)},${assColor(s.color)},${assColor(s.color)},&H40000000,&H40000000,${bold},0,0,0,100,100,0,0,3,${Math.round(16 * k)},0,5,${Math.round(80 * k)},${Math.round(80 * k)},0,1`,
    `Style: CapMin,${s.font},${Math.round(s.size * 0.7 * k)},${assColor(s.color)},${assColor(s.color)},&H00000000,&HA0000000,0,0,0,0,100,100,0,0,1,0,${Math.round(3 * k)},5,${Math.round(80 * k)},${Math.round(80 * k)},0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...frames.map((f) => captionEvent(f, p)),
    ...textClips.map((c) => textClipEvent(c, p))
  ]
  return lines.join('\n') + '\n'
}
