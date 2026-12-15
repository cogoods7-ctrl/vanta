// Caption emphasis and emoji: pick out the words that carry a sentence (numbers, strong words,
// key nouns) so captions can colour them, and match words to emoji. Pure rules, runs instantly.
import type { TimelineWord } from './timeline'

const STOP = new Set(
  `a an the and or but so if then than that this these those there here is are was were be been being am do does did done
  have has had having i me my mine you your yours he him his she her hers it its we us our they them their what which who
  whom whose when where why how all any both each few more most other some such no nor not only own same too very can will
  just should would could might must shall may of at by for with about against between into through during before after
  above below to from up down in out on off over under again further once also really actually like um uh okay ok yeah yes
  gonna wanna kind sort thing things stuff get got going go goes went know think say said make made want lot because well
  even still every something anything nothing everything someone people way much many back right now today`.split(/\s+/)
)

const STRONG = new Set(
  `never always nobody everyone everybody secret secrets mistake mistakes truth crazy insane best worst biggest huge massive
  stop must need important free money rich broke million billion thousand hundred percent double triple fastest easiest
  hardest simple simplest new first last only exactly literally seriously completely totally impossible guaranteed proven
  wrong right love hate fail failed failure win won winning success successful hack trick tip tips rule rules key problem
  solution results result changed change dangerous warning shocking amazing incredible`.split(/\s+/)
)

const clean = (t: string): string => t.toLowerCase().replace(/[^a-z0-9'%$€£]/g, '').replace(/'s$/, '')

/** Why a word deserves emphasis, or null. */
export function keywordKind(text: string): 'number' | 'strong' | 'content' | null {
  const raw = text.trim()
  if (/\d/.test(raw) || /[$€£%]/.test(raw)) return 'number'
  const w = clean(raw)
  if (!w) return null
  if (STRONG.has(w)) return 'strong'
  if (STOP.has(w)) return null
  if (w.length >= 7) return 'content'
  return null
}

/**
 * Indices (into `words`) to emphasise: every number and strong word, plus the longest content
 * word of a phrase when it has none, so roughly one word in five to eight stands out.
 */
export function emphasisIndices(words: Pick<TimelineWord, 'text' | 'filler'>[], phrase = 6): Set<number> {
  const out = new Set<number>()
  for (let a = 0; a < words.length; a += phrase) {
    let picked = false
    let best = -1
    let bestLen = 0
    for (let i = a; i < Math.min(words.length, a + phrase); i++) {
      if (words[i].filler) continue
      const k = keywordKind(words[i].text)
      if (k === 'number' || k === 'strong') {
        out.add(i)
        picked = true
      } else if (k === 'content' && clean(words[i].text).length > bestLen) {
        best = i
        bestLen = clean(words[i].text).length
      }
    }
    if (!picked && best >= 0) out.add(best)
  }
  return out
}

// ---------- emoji ----------

const EMOJI: [RegExp, string][] = [
  [/^(money|cash|dollars?|paid|pay|salary|income|rich|profit|revenue|budget)$/, '💰'],
  [/^(fire|hot|lit|insane|crazy)$/, '🔥'],
  [/^(love|loved|loving|heart|favou?rite)$/, '❤️'],
  [/^(laugh|laughing|funny|hilarious|joke|lol)$/, '😂'],
  [/^(idea|ideas|think|thinking|smart|genius|brain|learn|learned|lesson)$/, '💡'],
  [/^(time|minutes?|hours?|clock|late|early|deadline)$/, '⏰'],
  [/^(win|won|winning|winner|champion|trophy|best)$/, '🏆'],
  [/^(goal|goals|target|focus|aim)$/, '🎯'],
  [/^(growth|grow|growing|increase|up|rise|more)$/, '📈'],
  [/^(drop|decrease|down|lose|lost|loss|crash)$/, '📉'],
  [/^(rocket|launch|launched|fast|faster|fastest|quick|quickly|speed)$/, '🚀'],
  [/^(stop|no|never|don't|dont|wrong|mistake|mistakes)$/, '🚫'],
  [/^(yes|correct|right|done|perfect|exactly)$/, '✅'],
  [/^(warning|careful|danger|dangerous|risk|risky)$/, '⚠️'],
  [/^(secret|secrets|hidden|private)$/, '🤫'],
  [/^(shocked|shocking|wow|surprise|surprised|unbelievable)$/, '😱'],
  [/^(sad|cry|crying|tears|depressed)$/, '😢'],
  [/^(angry|mad|hate|furious)$/, '😡'],
  [/^(cool|chill|relax|relaxed|easy)$/, '😎'],
  [/^(work|working|job|office|business|career|boss)$/, '💼'],
  [/^(phone|call|text|app|apps)$/, '📱'],
  [/^(computer|laptop|code|coding|software|tech)$/, '💻'],
  [/^(food|eat|eating|hungry|dinner|lunch|breakfast|cook|cooking)$/, '🍽️'],
  [/^(coffee|caffeine)$/, '☕'],
  [/^(pizza)$/, '🍕'],
  [/^(gym|workout|train|training|muscle|strong|strength|fitness)$/, '💪'],
  [/^(run|running|runner|marathon)$/, '🏃'],
  [/^(sleep|sleeping|tired|bed|nap)$/, '😴'],
  [/^(music|song|songs|sing|singing|beat)$/, '🎵'],
  [/^(camera|photo|photos|picture|video|videos|film|filming)$/, '🎥'],
  [/^(travel|trip|flight|fly|flying|plane|vacation|holiday)$/, '✈️'],
  [/^(home|house|apartment|room)$/, '🏠'],
  [/^(car|cars|drive|driving)$/, '🚗'],
  [/^(world|global|earth|everywhere|international)$/, '🌍'],
  [/^(sun|sunny|summer|beach)$/, '☀️'],
  [/^(rain|raining|storm)$/, '🌧️'],
  [/^(book|books|read|reading|study|studying|school)$/, '📚'],
  [/^(question|questions|why|how|what)$/, '❓'],
  [/^(gift|present|free|bonus)$/, '🎁'],
  [/^(party|celebrate|celebration|birthday)$/, '🎉'],
  [/^(star|stars|famous|celebrity|amazing|incredible)$/, '⭐'],
  [/^(eyes|look|looking|watch|watching|see)$/, '👀'],
  [/^(hundred|100|perfect)$/, '💯'],
  [/^(dog|dogs|puppy)$/, '🐶'],
  [/^(cat|cats|kitten)$/, '🐱'],
  [/^(baby|kids?|children|child)$/, '👶'],
  [/^(friend|friends|team|together|family)$/, '🤝'],
  [/^(health|healthy|doctor|medicine)$/, '🩺'],
  [/^(power|energy|electric)$/, '⚡'],
  [/^(diamond|luxury|premium|expensive)$/, '💎'],
  [/^(clean|cleaning|fresh)$/, '✨'],
  [/^(magic|magical)$/, '🪄'],
  [/^(thank|thanks|grateful|pray|please)$/, '🙏'],
  [/^(mind|mindblowing|blown|unreal)$/, '🤯']
]

export function emojiFor(text: string): string | null {
  const w = clean(text)
  if (!w || w.length < 2) return null
  for (const [re, e] of EMOJI) if (re.test(w)) return e
  return null
}

export interface EmojiPick {
  /** Timeline time of the word. */
  t: number
  end: number
  emoji: string
  word: string
}

/** One emoji at most every `gap` seconds, preferring emphasised words; never the same twice in a row. */
export function pickEmoji(words: TimelineWord[], gap = 3.5, max = 40): EmojiPick[] {
  const emph = emphasisIndices(words)
  const out: EmojiPick[] = []
  let last = -Infinity
  // Two passes: emphasised words first claim their slots, then the rest fill gaps.
  const cands = words
    .map((w, i) => ({ w, i, e: w.filler ? null : emojiFor(w.text) }))
    .filter((x) => x.e)
    .sort((a, b) => Number(emph.has(b.i)) - Number(emph.has(a.i)) || a.w.tStart - b.w.tStart)
  for (const c of cands) {
    if (out.some((o) => Math.abs(o.t - c.w.tStart) < gap)) continue
    out.push({ t: c.w.tStart, end: c.w.tEnd, emoji: c.e!, word: c.w.text })
    if (out.length >= max) break
  }
  out.sort((a, b) => a.t - b.t)
  // Avoid the same emoji back to back.
  return out.filter((o, i) => {
    const keep = i === 0 || o.emoji !== out[i - 1].emoji || o.t - last > gap * 3
    if (keep) last = o.t
    return keep
  })
}
