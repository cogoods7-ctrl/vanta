// WebGL2 colour engine for the live preview. It reproduces, in the same order, the ffmpeg filters
// the exporter uses (shared/grade.ts): colour match, exposure, white balance, basic eq, curves,
// colour wheels, HSL, LUT, sharpen and vignette, plus chroma key.
import { type ChromaKey, type ColorFilters, type ColorGrade, HSL_RANGES } from '@shared/model'
import { curveLut, isNeutralFilters, isNeutralGrade, kelvinFor, kelvinRgb, masterCurve, vignetteAngle } from '@shared/grade'

export interface FxInput {
  filters: ColorFilters
  grade?: ColorGrade
  chroma?: ChromaKey
}

export const needsFx = (c: FxInput): boolean => !!c.chroma || !isNeutralFilters(c.filters) || !isNeutralGrade(c.grade)

const VS = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`

const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSrc;
uniform sampler2D uCurves;
uniform sampler3D uLut;
uniform vec2 uTexel;
uniform vec2 uSize;
uniform bool uKey;
uniform vec2 uKeyUV;
uniform float uKeySim;
uniform float uKeyBlend;
uniform float uSharpen;
uniform bool uMatch;
uniform vec3 uMatchGain;
uniform vec3 uMatchOff;
uniform float uExposure;
uniform bool uTempOn;
uniform vec3 uTemp;
uniform bool uEqOn;
uniform vec3 uEq;
uniform bool uCurvesOn;
uniform bool uBalOn;
uniform vec3 uBalS;
uniform vec3 uBalM;
uniform vec3 uBalH;
uniform bool uHslOn;
uniform vec3 uHsl[6];
uniform bool uLutOn;
uniform float uLutSize;
uniform float uLutMix;
uniform float uVig;

float mx3(vec3 c) { return max(c.r, max(c.g, c.b)); }
float mn3(vec3 c) { return min(c.r, min(c.g, c.b)); }
vec3 rgb2yuv(vec3 c) { float y = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b; return vec3(y, (c.b - y) * 0.564 + 0.5, (c.r - y) * 0.713 + 0.5); }
vec3 yuv2rgb(vec3 v) { float y = v.x; float u = v.y - 0.5; float w = v.z - 0.5; return vec3(y + 1.403 * w, y - 0.344 * u - 0.714 * w, y + 1.773 * u); }
vec3 rgb2hsl(vec3 c) {
  float M = mx3(c); float m = mn3(c); float l = (M + m) * 0.5; float d = M - m;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / (2.0 - M - m) : d / (M + m);
  float h = M == c.r ? (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0) : M == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, s, l);
}
float hue2rgb(float p, float q, float t) {
  t = fract(t);
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 hsl2rgb(vec3 h) {
  if (h.y < 1e-5) return vec3(h.z);
  float q = h.z < 0.5 ? h.z * (1.0 + h.y) : h.z + h.y - h.z * h.y;
  float p = 2.0 * h.z - q;
  return vec3(hue2rgb(p, q, h.x + 1.0 / 3.0), hue2rgb(p, q, h.x), hue2rgb(p, q, h.x - 1.0 / 3.0));
}
// ffmpeg colorbalance
float comp(float v, float l, float s, float m, float h) {
  const float a = 4.0; const float b = 0.333; const float sc = 0.7;
  s *= clamp((b - l) * a + 0.5, 0.0, 1.0) * sc;
  m *= clamp((l - b) * a + 0.5, 0.0, 1.0) * clamp((1.0 - l - b) * a + 0.5, 0.0, 1.0) * sc;
  h *= clamp((l + b - 1.0) * a + 0.5, 0.0, 1.0) * sc;
  return clamp(v + s + m + h, 0.0, 1.0);
}
const float HUES[6] = float[6](0.0, 60.0, 120.0, 180.0, 240.0, 300.0);

void main() {
  vec4 src = texture(uSrc, vUv);
  vec3 c = src.rgb;
  float a = src.a;
  if (uKey) {
    vec3 y = rgb2yuv(c);
    float d = sqrt((pow(y.y - uKeyUV.x, 2.0) + pow(y.z - uKeyUV.y, 2.0)) / 2.0);
    a *= uKeyBlend > 0.0001 ? clamp((d - uKeySim) / uKeyBlend, 0.0, 1.0) : (d > uKeySim ? 1.0 : 0.0);
  }
  if (uSharpen > 0.0) {
    vec3 blur = (texture(uSrc, vUv + vec2(uTexel.x, 0.0)).rgb + texture(uSrc, vUv - vec2(uTexel.x, 0.0)).rgb +
                 texture(uSrc, vUv + vec2(0.0, uTexel.y)).rgb + texture(uSrc, vUv - vec2(0.0, uTexel.y)).rgb) * 0.25;
    c = clamp(c + uSharpen * (c - blur), 0.0, 1.0);
  }
  if (uMatch) c = clamp(c * uMatchGain + uMatchOff, 0.0, 1.0);
  c *= uExposure;
  if (uTempOn) {
    vec3 n = c * uTemp;
    c = n * ((mx3(c) + mn3(c) + 1e-6) / (mx3(n) + mn3(n) + 1e-6));
  }
  if (uEqOn) {
    vec3 y = rgb2yuv(clamp(c, 0.0, 1.0));
    y.x = (y.x - 0.5) * uEq.y + 0.5 + uEq.x;
    y.yz = (y.yz - 0.5) * uEq.z + 0.5;
    c = yuv2rgb(y);
  }
  c = clamp(c, 0.0, 1.0);
  if (uCurvesOn) {
    vec3 k = c * (255.0 / 256.0) + 0.5 / 256.0;
    c = vec3(texture(uCurves, vec2(k.r, 0.5)).r, texture(uCurves, vec2(k.g, 0.5)).g, texture(uCurves, vec2(k.b, 0.5)).b);
  }
  if (uBalOn) {
    float l = (mx3(c) + mn3(c)) * 0.5;
    vec3 n = vec3(comp(c.r, l, uBalS.r, uBalM.r, uBalH.r), comp(c.g, l, uBalS.g, uBalM.g, uBalH.g), comp(c.b, l, uBalS.b, uBalM.b, uBalH.b));
    vec3 h = rgb2hsl(n);
    c = hsl2rgb(vec3(h.x, h.y, l));
  }
  if (uHslOn) {
    vec3 h = rgb2hsl(c);
    float hue = h.x * 360.0;
    vec3 adj = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      float dist = abs(mod(hue - HUES[i] + 540.0, 360.0) - 180.0);
      adj += clamp(1.0 - dist / 60.0, 0.0, 1.0) * uHsl[i];
    }
    float w = smoothstep(0.02, 0.2, h.y);
    h.x = fract(h.x + adj.x * w / 360.0 + 1.0);
    h.y = clamp(h.y * (1.0 + adj.y * w), 0.0, 1.0);
    h.z = clamp(h.z + adj.z * 0.25 * w * h.y, 0.0, 1.0);
    c = hsl2rgb(h);
  }
  if (uLutOn) {
    vec3 l = texture(uLut, c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize).rgb;
    c = mix(c, l, uLutMix);
  }
  if (uVig > 0.0) {
    vec2 p = (vUv - 0.5) * uSize;
    float d = length(p) / length(uSize * 0.5);
    float f = cos(uVig * min(d, 1.0));
    c *= f * f * f * f;
  }
  outColor = vec4(clamp(c, 0.0, 1.0) * a, a);
}`

interface Lut {
  tex: WebGLTexture
  size: number
}

/** Parse an Adobe/Resolve .cube 3D LUT. */
export function parseCube(text: string): { size: number; data: Float32Array } | null {
  let size = 0
  const values: number[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('LUT_3D_SIZE')) size = Number(line.split(/\s+/)[1])
    else if (/^[-\d.]/.test(line)) {
      const p = line.split(/\s+/).map(Number)
      if (p.length >= 3) values.push(p[0], p[1], p[2])
    }
  }
  if (!size || values.length < size * size * size * 3) return null
  return { size, data: new Float32Array(values.slice(0, size * size * size * 3)) }
}

export class GlFx {
  readonly canvas: HTMLCanvasElement
  private gl: WebGL2RenderingContext
  private prog: WebGLProgram
  private src: WebGLTexture
  private curves: WebGLTexture
  private curvesKey = ''
  private loc = new Map<string, WebGLUniformLocation | null>()
  private luts = new Map<string, Lut | 'loading' | 'failed'>()
  private emptyLut: WebGLTexture
  onLutLoaded: () => void = () => undefined

  constructor() {
    this.canvas = document.createElement('canvas')
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true, antialias: false })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    const sh = (type: number, code: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, code)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error')
      return s
    }
    const p = gl.createProgram()!
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS))
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error')
    this.prog = p
    gl.useProgram(p)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(p, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
    const tex2d = (): WebGLTexture => {
      const t = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return t
    }
    this.src = tex2d()
    this.curves = tex2d()
    this.emptyLut = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_3D, this.emptyLut)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.uniform1i(this.u('uSrc'), 0)
    gl.uniform1i(this.u('uCurves'), 1)
    gl.uniform1i(this.u('uLut'), 2)
  }

  private u(name: string): WebGLUniformLocation | null {
    if (!this.loc.has(name)) this.loc.set(name, this.gl.getUniformLocation(this.prog, name))
    return this.loc.get(name)!
  }

  private lut(path: string): Lut | null {
    const hit = this.luts.get(path)
    if (hit && hit !== 'loading' && hit !== 'failed') return hit
    if (!hit) {
      this.luts.set(path, 'loading')
      void window.vanta.readLut(path).then((text) => {
        const cube = text ? parseCube(text) : null
        if (!cube) {
          this.luts.set(path, 'failed')
          return
        }
        const gl = this.gl
        const tex = gl.createTexture()!
        gl.bindTexture(gl.TEXTURE_3D, tex)
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE)
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, cube.size, cube.size, cube.size, 0, gl.RGB, gl.FLOAT, cube.data)
        this.luts.set(path, { tex, size: cube.size })
        this.onLutLoaded()
      })
    }
    return null
  }

  /** Run the effects on `src` and return the GL canvas (valid until the next call). */
  process(src: TexImageSource, srcW: number, srcH: number, fx: FxInput, outW = srcW, outH = srcH): HTMLCanvasElement {
    const gl = this.gl
    const w = Math.max(1, Math.round(outW))
    const h = Math.max(1, Math.round(outH))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    gl.viewport(0, 0, w, h)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.src)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    const g = fx.grade
    const f = fx.filters
    gl.uniform2f(this.u('uTexel'), 1 / Math.max(1, srcW), 1 / Math.max(1, srcH))
    gl.uniform2f(this.u('uSize'), w, h)
    // Chroma key.
    gl.uniform1i(this.u('uKey'), fx.chroma ? 1 : 0)
    if (fx.chroma) {
      const hex = fx.chroma.color.replace('#', '')
      const r = parseInt(hex.slice(0, 2), 16) / 255
      const gg = parseInt(hex.slice(2, 4), 16) / 255
      const b = parseInt(hex.slice(4, 6), 16) / 255
      const y = 0.299 * r + 0.587 * gg + 0.114 * b
      gl.uniform2f(this.u('uKeyUV'), (b - y) * 0.564 + 0.5, (r - y) * 0.713 + 0.5)
      gl.uniform1f(this.u('uKeySim'), fx.chroma.similarity)
      gl.uniform1f(this.u('uKeyBlend'), fx.chroma.blend)
    }
    gl.uniform1f(this.u('uSharpen'), g?.sharpen ? g.sharpen * 1.5 : 0)
    gl.uniform1i(this.u('uMatch'), g?.match ? 1 : 0)
    if (g?.match) {
      gl.uniform3f(this.u('uMatchGain'), g.match.r[0], g.match.g[0], g.match.b[0])
      gl.uniform3f(this.u('uMatchOff'), g.match.r[1], g.match.g[1], g.match.b[1])
    }
    gl.uniform1f(this.u('uExposure'), Math.pow(2, g?.exposure ?? 0))
    gl.uniform1i(this.u('uTempOn'), g?.temperature ? 1 : 0)
    if (g?.temperature) {
      const k = kelvinRgb(kelvinFor(g.temperature))
      gl.uniform3f(this.u('uTemp'), k.r, k.g, k.b)
    }
    gl.uniform1i(this.u('uEqOn'), isNeutralFilters(f) ? 0 : 1)
    gl.uniform3f(this.u('uEq'), f.brightness, f.contrast, f.saturation)
    // Curves: per channel, then master (as ffmpeg does).
    let curvesOn = false
    if (g) {
      const master = masterCurve(g)
      const key = JSON.stringify([master, g.curves.r, g.curves.g, g.curves.b])
      const identity = (pts: [number, number][]): boolean => pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1
      curvesOn = !(identity(master) && identity(g.curves.r) && identity(g.curves.g) && identity(g.curves.b))
      if (curvesOn && key !== this.curvesKey) {
        const m = curveLut(master)
        const ch = [curveLut(g.curves.r), curveLut(g.curves.g), curveLut(g.curves.b)]
        const data = new Uint8Array(256 * 4)
        for (let i = 0; i < 256; i++) {
          for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(m[Math.round(ch[c][i] * 255)] * 255)
          data[i * 4 + 3] = 255
        }
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, this.curves)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
        this.curvesKey = key
      }
    }
    gl.uniform1i(this.u('uCurvesOn'), curvesOn ? 1 : 0)
    const bal = !!g && (g.tint !== 0 || [g.lift, g.gamma, g.gain].some((v) => v.r || v.g || v.b))
    gl.uniform1i(this.u('uBalOn'), bal ? 1 : 0)
    if (g && bal) {
      gl.uniform3f(this.u('uBalS'), g.lift.r, g.lift.g, g.lift.b)
      gl.uniform3f(this.u('uBalM'), g.gamma.r, g.gamma.g - g.tint * 0.25, g.gamma.b)
      gl.uniform3f(this.u('uBalH'), g.gain.r, g.gain.g, g.gain.b)
    }
    const hsl = HSL_RANGES.map((r) => g?.hsl[r] ?? { h: 0, s: 0, l: 0 })
    const hslOn = hsl.some((v) => v.h || v.s || v.l)
    gl.uniform1i(this.u('uHslOn'), hslOn ? 1 : 0)
    if (hslOn) gl.uniform3fv(this.u('uHsl'), hsl.flatMap((v) => [v.h, v.s, v.l]))
    const lut = g?.lut ? this.lut(g.lut.path) : null
    gl.uniform1i(this.u('uLutOn'), lut ? 1 : 0)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_3D, lut ? lut.tex : this.emptyLut)
    if (lut) {
      gl.uniform1f(this.u('uLutSize'), lut.size)
      gl.uniform1f(this.u('uLutMix'), g!.lut!.intensity)
    }
    gl.uniform1f(this.u('uVig'), g?.vignette ? vignetteAngle(g.vignette) : 0)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    return this.canvas
  }
}

let shared: GlFx | null | undefined
/** One effects engine for the whole app (null when WebGL2 is unavailable). */
export function glfx(): GlFx | null {
  if (shared === undefined) {
    try {
      shared = new GlFx()
    } catch (e) {
      console.warn('Colour effects preview unavailable:', e)
      shared = null
    }
  }
  return shared
}
