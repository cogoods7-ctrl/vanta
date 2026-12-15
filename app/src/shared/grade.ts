// Colour grading and audio effects: the ffmpeg filters for export, plus the maths the preview's
// WebGL shader reproduces (curves, colour temperature, vignette), so both look the same.
import {
  type AudioFx,
  type Clip,
  type ColorFilters,
  type ColorGrade,
  type CurvePoint,
  HSL_RANGES,
  type HslRange,
  IDENTITY_CURVE,
  type Rgb,
  defaultGrade
} from './model'

const n3 = (v: number): string => (Math.round(v * 1000) / 1000).toString()
const isIdentity = (pts: CurvePoint[] | undefined): boolean =>
  !pts || (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1)
const zeroRgb = (c: Rgb): boolean => !c.r && !c.g && !c.b

export function isNeutralFilters(f: ColorFilters): boolean {
  return f.brightness === 0 && f.contrast === 1 && f.saturation === 1
}

export function isNeutralGrade(g: ColorGrade | undefined): boolean {
  if (!g) return true
  return (
    !g.exposure && !g.temperature && !g.tint && !g.highlights && !g.shadows &&
    zeroRgb(g.lift) && zeroRgb(g.gamma) && zeroRgb(g.gain) &&
    isIdentity(g.curves.master) && isIdentity(g.curves.r) && isIdentity(g.curves.g) && isIdentity(g.curves.b) &&
    !Object.values(g.hsl).some((v) => v && (v.h || v.s || v.l)) &&
    !g.vignette && !g.sharpen && !g.lut && !g.match
  )
}

// ---------- curves ----------

/** Natural cubic spline through the points (what ffmpeg's curves filter uses), sampled to n values. */
export function curveLut(points: CurvePoint[], n = 256): Float32Array {
  const pts = [...points].sort((a, b) => a[0] - b[0])
  const out = new Float32Array(n)
  if (pts.length < 2) {
    for (let i = 0; i < n; i++) out[i] = i / (n - 1)
    return out
  }
  const m = pts.length
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  // Second derivatives (natural boundary: 0 at both ends).
  const y2 = new Array(m).fill(0)
  const u = new Array(m).fill(0)
  for (let i = 1; i < m - 1; i++) {
    const sig = (xs[i] - xs[i - 1]) / (xs[i + 1] - xs[i - 1])
    const p = sig * y2[i - 1] + 2
    y2[i] = (sig - 1) / p
    const d = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) - (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1])
    u[i] = ((6 * d) / (xs[i + 1] - xs[i - 1]) - sig * u[i - 1]) / p
  }
  for (let k = m - 2; k >= 0; k--) y2[k] = y2[k] * y2[k + 1] + u[k]
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1)
    let v: number
    if (x <= xs[0]) v = ys[0]
    else if (x >= xs[m - 1]) v = ys[m - 1]
    else {
      let k = 0
      while (k < m - 2 && x > xs[k + 1]) k++
      const h = xs[k + 1] - xs[k]
      const a = (xs[k + 1] - x) / h
      const b = (x - xs[k]) / h
      v = a * ys[k] + b * ys[k + 1] + ((a ** 3 - a) * y2[k] + (b ** 3 - b) * y2[k + 1]) * (h * h) / 6
    }
    out[i] = Math.min(1, Math.max(0, v))
  }
  return out
}

/** The master curve with the Shadows / Highlights sliders folded in. */
export function masterCurve(g: ColorGrade): CurvePoint[] {
  if (!g.shadows && !g.highlights) return g.curves.master
  const lut = curveLut(g.curves.master, 256)
  const at = (x: number): number => lut[Math.round(x * 255)]
  const xs = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]
  return xs.map((x) => {
    const sh = g.shadows * 0.12 * Math.max(0, 1 - Math.abs(x - 0.25) / 0.25)
    const hi = g.highlights * 0.12 * Math.max(0, 1 - Math.abs(x - 0.75) / 0.25)
    return [x, Math.min(1, Math.max(0, at(x) + sh + hi))] as CurvePoint
  })
}

const curveArg = (pts: CurvePoint[]): string => `'${[...pts].sort((a, b) => a[0] - b[0]).map(([x, y]) => `${n3(x)}/${n3(y)}`).join(' ')}'`

// ---------- colour temperature (same maths as ffmpeg's colortemperature) ----------

export const kelvinFor = (temperature: number): number => (temperature >= 0 ? 6500 - temperature * 2500 : 6500 - temperature * 4000)

/** RGB multiplier for a light source at `k` kelvin (ffmpeg kelvin2rgb). */
export function kelvinRgb(k: number): Rgb {
  const t = k / 100
  let r: number
  let g: number
  let b: number
  if (t <= 66) {
    r = 1
    g = Math.min(1, Math.max(0, 0.39008157876901960784 * Math.log(t) - 0.63184144378862745098))
  } else {
    r = Math.min(1, Math.max(0, 1.29293618606274509804 * Math.pow(t - 60, -0.1332047592)))
    g = Math.min(1, Math.max(0, 1.12989086089529411765 * Math.pow(t - 60, -0.0755148492)))
  }
  if (t >= 66) b = 1
  else if (t <= 19) b = 0
  else b = Math.min(1, Math.max(0, 0.54320678911019607843 * Math.log(t - 10) - 1.19625408914))
  return { r, g, b }
}

/** Wheel position (angle in degrees, amount 0..1) to an RGB offset. */
export function wheelToRgb(angle: number, amount: number): Rgb {
  const a = (angle * Math.PI) / 180
  // Red at 0°, green at 120°, blue at 240°.
  const r = Math.cos(a)
  const g = Math.cos(a - (2 * Math.PI) / 3)
  const b = Math.cos(a - (4 * Math.PI) / 3)
  return { r: (r * amount) / 2, g: (g * amount) / 2, b: (b * amount) / 2 }
}

export function rgbToWheel(c: Rgb): { angle: number; amount: number } {
  // Inverse of wheelToRgb for offsets produced by it (sum is zero).
  const x = c.r - (c.g + c.b) / 2
  const y = ((c.g - c.b) * Math.sqrt(3)) / 2
  const amount = Math.min(1, (Math.hypot(x, y) * 4) / 3)
  return { angle: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, amount }
}

export const HSL_CODES: Record<HslRange, string> = { red: 'r', yellow: 'y', green: 'g', cyan: 'c', blue: 'b', magenta: 'm' }
export const HSL_HUES: Record<HslRange, number> = { red: 0, yellow: 60, green: 120, cyan: 180, blue: 240, magenta: 300 }

/** Vignette strength (0..1) to ffmpeg's vignette angle. */
export const vignetteAngle = (v: number): number => 0.15 + v * 1.0

/**
 * ffmpeg filters for a clip's colour, in the order the preview shader applies them.
 * `lutPath` overrides the LUT path (the exporter passes an escaped copy).
 */
export function gradeFilters(filters: ColorFilters, g: ColorGrade | undefined, esc: (p: string) => string = (p) => p): string[] {
  const out: string[] = []
  if (g?.match) {
    const ch = (v: [number, number]): string => `'clip(val*${n3(v[0])}+${n3(v[1] * 255)},0,255)'`
    out.push(`lutrgb=r=${ch(g.match.r)}:g=${ch(g.match.g)}:b=${ch(g.match.b)}`)
  }
  if (g?.exposure) out.push(`exposure=exposure=${n3(g.exposure)}`)
  if (g?.temperature) out.push(`colortemperature=temperature=${Math.round(kelvinFor(g.temperature))}:pl=1`)
  if (!isNeutralFilters(filters))
    out.push(`eq=brightness=${n3(filters.brightness)}:contrast=${n3(filters.contrast)}:saturation=${n3(filters.saturation)}`)
  if (g) {
    const master = masterCurve(g)
    const parts: string[] = []
    if (!isIdentity(master)) parts.push(`m=${curveArg(master)}`)
    if (!isIdentity(g.curves.r)) parts.push(`r=${curveArg(g.curves.r)}`)
    if (!isIdentity(g.curves.g)) parts.push(`g=${curveArg(g.curves.g)}`)
    if (!isIdentity(g.curves.b)) parts.push(`b=${curveArg(g.curves.b)}`)
    if (parts.length) out.push(`curves=${parts.join(':')}`)
    const tintG = -g.tint * 0.25
    if (!zeroRgb(g.lift) || !zeroRgb(g.gamma) || !zeroRgb(g.gain) || g.tint) {
      const { lift: s, gamma: m, gain: h } = g
      out.push(
        `colorbalance=rs=${n3(s.r)}:gs=${n3(s.g)}:bs=${n3(s.b)}:rm=${n3(m.r)}:gm=${n3(m.g + tintG)}:bm=${n3(m.b)}:rh=${n3(h.r)}:gh=${n3(h.g)}:bh=${n3(h.b)}:pl=1`
      )
    }
    for (const r of HSL_RANGES) {
      const v = g.hsl[r]
      if (!v || (!v.h && !v.s && !v.l)) continue
      out.push(`huesaturation=hue=${n3(v.h)}:saturation=${n3(v.s)}:intensity=${n3(v.l * 0.5)}:colors=${HSL_CODES[r]}`)
    }
    if (g.lut) out.push(`lut3d=file='${esc(g.lut.path)}':interp=tetrahedral`)
    if (g.sharpen) out.push(`unsharp=5:5:${n3(g.sharpen * 1.5)}:5:5:0`)
    if (g.vignette) out.push(`vignette=angle=${n3(vignetteAngle(g.vignette))}`)
  }
  return out
}

export function needsGrade(c: Pick<Clip, 'filters' | 'grade'>): boolean {
  return !isNeutralFilters(c.filters) || !isNeutralGrade(c.grade)
}

// ---------- looks ----------

export interface Look {
  name: string
  filters: ColorFilters
  grade: ColorGrade
}

function look(name: string, filters: Partial<ColorFilters>, grade: Partial<ColorGrade>): Look {
  return { name, filters: { brightness: 0, contrast: 1, saturation: 1, ...filters }, grade: { ...defaultGrade(), ...grade } }
}

export const BUILTIN_LOOKS: Look[] = [
  look('Moody', { contrast: 1.18, saturation: 0.78 }, { exposure: -0.15, lift: { r: -0.02, g: 0, b: 0.05 }, vignette: 0.25 }),
  look('Teal & orange', { saturation: 1.1 }, { lift: { r: -0.06, g: 0.01, b: 0.08 }, gain: { r: 0.08, g: 0.02, b: -0.07 } }),
  look('Cinematic', { contrast: 1.1, saturation: 0.9 }, { exposure: -0.1, lift: { r: -0.03, g: 0.01, b: 0.06 }, gain: { r: 0.04, g: 0.01, b: -0.03 }, vignette: 0.3 }),
  look('Vintage', { saturation: 0.8 }, { temperature: 0.3, curves: { master: [[0, 0.08], [0.5, 0.52], [1, 0.92]], r: [...IDENTITY_CURVE], g: [...IDENTITY_CURVE], b: [...IDENTITY_CURVE] } }),
  look('Film fade', { contrast: 0.95 }, { curves: { master: [[0, 0.1], [0.3, 0.3], [0.7, 0.72], [1, 0.94]], r: [...IDENTITY_CURVE], g: [...IDENTITY_CURVE], b: [...IDENTITY_CURVE] }, vignette: 0.3 }),
  look('Punchy', { contrast: 1.15, saturation: 1.3 }, { sharpen: 0.3, vignette: 0.15 }),
  look('Warm', {}, { temperature: 0.4 }),
  look('Cool', {}, { temperature: -0.4 }),
  look('Black & white', { contrast: 1.15, saturation: 0 }, {}),
  look('Bright & airy', { contrast: 0.92, saturation: 0.95 }, { exposure: 0.25, shadows: 0.4, temperature: 0.1 })
]

// ---------- audio ----------

/** ffmpeg audio filters for a clip's effects. */
export function audioFxFilters(fx: AudioFx | undefined, rnnModel: string | null, esc: (p: string) => string = (p) => p): string[] {
  if (!fx) return []
  const out: string[] = []
  if (fx.denoise) out.push(rnnModel ? `arnndn=m='${esc(rnnModel)}':mix=0.95` : 'afftdn=nf=-25')
  if (fx.enhance)
    out.push('highpass=f=80', 'equalizer=f=250:t=q:w=1:g=-2', 'equalizer=f=3500:t=q:w=1:g=3', 'acompressor=threshold=0.1:ratio=3:attack=10:release=150:makeup=1.5')
  if (fx.eqLow) out.push(`bass=g=${n3(fx.eqLow)}:f=120`)
  if (fx.eqMid) out.push(`equalizer=f=1000:t=q:w=0.9:g=${n3(fx.eqMid)}`)
  if (fx.eqHigh) out.push(`treble=g=${n3(fx.eqHigh)}:f=6000`)
  if (fx.compressor) out.push('acompressor=threshold=0.125:ratio=4:attack=5:release=100:makeup=2')
  return out
}

export const hasAudioFx = (fx: AudioFx | undefined): boolean =>
  !!fx && (fx.denoise || fx.enhance || !!fx.eqLow || !!fx.eqMid || !!fx.eqHigh || fx.compressor)
