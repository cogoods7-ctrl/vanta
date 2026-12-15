import { execFileSync } from 'node:child_process'
import { mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { createProject, defaultGrade, newAdjustmentClip, newMediaClip, newTextClip, type Asset } from '@shared/model'
import { type RenderOptions, buildRenderPlan, planChunks } from '@shared/render'
import { removeRanges } from '@shared/timeline'
import { executeRenderPlan, ffmpegPath, probe, waveform, detectSilence, makeThumbStrip } from '../src/main/ffmpeg'

const dir = path.join(process.env.VANTA_TEST_DIR ?? tmpdir(), 'vanta-render-test')
const src = path.join(dir, 'src.mp4')
const fonts = path.resolve(__dirname, '../resources/fonts')
const ENC = { videoEncoder: 'libx264', bitrateMbps: 8, crf: 23, audioBitrateK: 160 }
const opts = (o: Partial<RenderOptions> = {}): RenderOptions => ({ format: 'mp4-h264', overlays: {}, masks: {}, rnnModel: null, loudness: null, ...o })
/** RGB of one pixel of a rendered frame. */
function pixel(file: string, t: number, x: number, y: number): [number, number, number] {
  const buf = execFileSync(ffmpegPath, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  return [buf[0], buf[1], buf[2]]
}

beforeAll(() => {
  mkdirSync(dir, { recursive: true })
  if (!existsSync(src))
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=12', '-f', 'lavfi', '-i',
      "aevalsrc='if(lt(mod(t,4),2),sin(440*2*PI*t)*0.5,0)':s=48000:d=12", '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src])
})

async function asset(): Promise<Asset> {
  const pr = await probe(src)
  return { id: 'a1', path: src, name: 'src', kind: 'video', duration: pr.duration, width: pr.width, height: pr.height, fps: pr.fps, hasAudio: pr.hasAudio, size: 1,
    faceTrack: { samples: [{ t: 0, cx: 0.2, cy: 0.5 }, { t: 12, cx: 0.8, cy: 0.5 }] },
    transcript: { language: 'en', model: 'x', words: [{ start: 0.2, end: 0.6, text: 'Testing' }, { start: 0.7, end: 1.1, text: 'captions' }, { start: 1.2, end: 1.6, text: 'here' }] } }
}

describe('render', () => {
  it('probes, waveforms and finds silence', async () => {
    const pr = await probe(src)
    expect(pr.width).toBe(1920)
    expect(pr.duration).toBeCloseTo(12, 0)
    const wf = await waveform(src, 20)
    expect(wf.length).toBeGreaterThan(200)
    const sil = await detectSilence(src)
    expect(sil.length).toBeGreaterThanOrEqual(2)
    expect(sil[0][0]).toBeCloseTo(2, 0)
    const th = await makeThumbStrip(await asset(), path.join(dir, 'thumbs.jpg'))
    expect(th!.count).toBe(6)
  })

  it('renders a 9:16 project with cuts, overlay, text, captions, speed and reframe', async () => {
    const a = await asset()
    let p = createProject('t', '9:16')
    p.settings.width = 540; p.settings.height = 960 // keep the test fast
    p.assets.push(a)
    const main = newMediaClip(a, 'video-1', 0)
    main.reframe = true
    const pip = newMediaClip(a, 'video-2', 1)
    pip.out = 3; pip.fit = 'fit'; pip.transform = { x: 0.2, y: -0.3, scale: 0.4, rotation: 0 }; pip.fadeIn = 0.5; pip.speed = 2; pip.muted = true
    pip.filters = { brightness: 0.1, contrast: 1.2, saturation: 0 }
    const txt = newTextClip('Hello Vanta', 'text-1', 0.5, 2)
    txt.fadeIn = 0.3
    const png = path.join(dir, 'text.png')
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=200x60', '-frames:v', '1', png])
    p.clips.push(main, pip, txt)
    p.captions.enabled = true
    p = removeRanges(p, [[4, 6], [8, 9]])
    const plan = buildRenderPlan(p, ENC, opts({ overlays: { [p.clips.find((c) => c.kind === 'text')!.id]: { path: png, width: 200, height: 60 } } }),
      { workDir: path.join(dir, 'work'), fontsDir: fonts, output: path.join(dir, 'out.mp4') })
    expect(plan.duration).toBeCloseTo(9, 1)
    expect(plan.files.find((f) => f.path.endsWith('.ass'))!.content).toContain('TESTING')
    let last = 0
    await executeRenderPlan(plan, { onProgress: (x) => (last = x.progress) })
    expect(last).toBe(1)
    const out = await probe(path.join(dir, 'out.mp4'))
    expect(out.width).toBe(540)
    expect(out.height).toBe(960)
    expect(out.hasAudio).toBe(true)
    expect(out.duration).toBeCloseTo(9, 0)
    // frame at 1.2s should have caption pixels; dump for manual inspection
    execFileSync(ffmpegPath, ['-y', '-ss', '1.3', '-i', path.join(dir, 'out.mp4'), '-frames:v', '1', path.join(dir, 'frame.png')])
  })

  it('animates keyframes, transitions, crop, blend, key, mask and adjustment layers', async () => {
    const a = await asset()
    const p = createProject('anim', '1:1')
    p.settings.width = 320; p.settings.height = 320
    p.assets.push(a)
    const w = path.join(dir, 'w2')
    // Clip A then B on the main track with a push transition between them.
    const A = newMediaClip(a, 'video-1', 0); A.out = 2
    const B = newMediaClip(a, 'video-1', 2); B.in = 4; B.out = 6
    B.transition = { type: 'push-left', duration: 1 }
    B.grade = { ...defaultGrade(), vignette: 0.8, curves: { master: [[0, 0.1], [1, 0.9]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } }
    // Overlay: a green box that grows (scale keyframes) and rotates, cropped, with a screen blend.
    const box = path.join(dir, 'green.png')
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=100x100', '-frames:v', '1', box])
    const T = newTextClip('box', 'text-1', 0, 4)
    T.keyframes = { scale: [{ t: 0, v: 0.5, ease: 'linear' }, { t: 3, v: 1.5 }], rotation: [{ t: 0, v: 0, ease: 'linear' }, { t: 3, v: 45 }], x: [{ t: 0, v: -0.3, ease: 'linear' }, { t: 3, v: 0.3 }] }
    T.crop = { l: 0.1, t: 0, r: 0.1, b: 0 }
    T.animIn = { type: 'pop', duration: 0.4 }
    // Keyed overlay: magenta source with green keyed out, plus an elliptical mask.
    const keyed = path.join(dir, 'keyed.png')
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=160x160', '-vf', 'drawbox=x=40:y=40:w=80:h=80:c=0xff00ff:t=fill', '-frames:v', '1', keyed])
    const K: Asset = { id: 'k1', path: keyed, name: 'k', kind: 'image', duration: 5, width: 160, height: 160, fps: 30, hasAudio: false, size: 1 }
    p.assets.push(K)
    const KC = newMediaClip(K, 'video-2', 0); KC.out = 4; KC.fit = 'fit'; KC.transform = { x: 0, y: 0.3, scale: 0.3, rotation: 0 }
    KC.chroma = { color: '#00ff00', similarity: 0.2, blend: 0.05 }
    KC.blend = 'screen'
    const maskPng = path.join(dir, 'mask.png')
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', maskPng])
    const ADJ = newAdjustmentClip('video-2', 3, 1)
    ADJ.filters = { brightness: 0, contrast: 1, saturation: 0 }
    p.clips.push(A, B, T, KC, ADJ)
    p.tracks = [...p.tracks]
    const plan = buildRenderPlan(p, ENC, opts({ overlays: { [T.id]: { path: box, width: 100, height: 100 } }, masks: { [KC.id]: maskPng } }),
      { workDir: w, fontsDir: fonts, output: path.join(dir, 'anim.mp4') })
    expect(plan.files.some((f) => f.path.endsWith('.cmd') && f.content.includes('scale@sc'))).toBe(true)
    await executeRenderPlan(plan)
    const out = path.join(dir, 'anim.mp4')
    const pr = await probe(out)
    expect(pr.duration).toBeCloseTo(4, 0)
    // Adjustment layer makes the last second greyscale.
    const [r, g, b] = pixel(out, 3.6, 160, 40)
    expect(Math.abs(r - g) + Math.abs(g - b)).toBeLessThan(24)
    // Contact sheet for eyeballing.
    execFileSync(ffmpegPath, ['-y', '-i', out, '-vf', 'fps=2,scale=160:160,tile=4x2', '-frames:v', '1', path.join(dir, 'anim-sheet.png')])
  }, 120_000)

  it('exports audio only, GIF and a still with loudness normalisation', async () => {
    const a = await asset()
    const p = createProject('fmt', '1:1')
    p.settings.width = 240; p.settings.height = 240
    p.assets.push(a)
    const c = newMediaClip(a, 'video-1', 0); c.out = 3
    c.audioFx = { denoise: true, enhance: true, eqLow: 3, eqMid: 0, eqHigh: -2, compressor: true }
    c.keyframes = { volume: [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 1 }] }
    p.clips.push(c)
    p.audio = { loudness: -16, duck: false, duckAmount: 0.5 }
    const rnn = path.resolve(__dirname, '../resources/rnnoise/speech.rnnn')
    for (const [format, ext] of [['m4a', 'm4a'], ['gif', 'gif'], ['png', 'png']] as const) {
      const output = path.join(dir, `fmt.${ext}`)
      const plan = buildRenderPlan(p, ENC, opts({ format, rnnModel: rnn, loudness: -16, range: format === 'png' ? [1, 1 + 1 / 30] : undefined }), { workDir: path.join(dir, `w-${ext}`), fontsDir: fonts, output })
      await executeRenderPlan(plan)
      expect(existsSync(output)).toBe(true)
    }
    const m = await probe(path.join(dir, 'fmt.m4a'))
    expect(m.hasAudio).toBe(true)
    expect(m.hasVideo).toBe(false)
  }, 120_000)

  it('chunks long multi-clip timelines', () => {
    const p = createProject()
    const a: Asset = { id: 'a', path: '/a.mp4', name: 'a', kind: 'video', duration: 1000, width: 1920, height: 1080, fps: 30, hasAudio: true, size: 1 }
    p.assets.push(a)
    for (let i = 0; i < 40; i++) { const c = newMediaClip(a, 'video-1', i * 2); c.in = i * 10; c.out = i * 10 + 2; p.clips.push(c) }
    const chunks = planChunks(p, 30)
    expect(chunks.length).toBeGreaterThan(5)
    expect(chunks[0][0]).toBe(0)
    expect(chunks[chunks.length - 1][1]).toBeCloseTo(80)
  })

  it('replaces the background behind the person using the matte', async () => {
    const a = await asset()
    // Matte: "person" on the left half (white), background on the right (black).
    const matte = path.join(dir, 'matte.mp4')
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=15:d=12', '-vf', 'drawbox=x=0:y=0:w=160:h=180:c=white:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', matte])
    a.matte = { path: matte, fps: 15, width: 320, height: 180 }
    const p = createProject('bg', '16:9')
    p.settings.width = 640; p.settings.height = 360
    p.assets.push(a)
    const c = newMediaClip(a, 'video-1', 0)
    c.out = 2
    c.background = { mode: 'color', amount: 0, color: '#00ff00' }
    p.clips.push(c)
    const out = path.join(dir, 'bg.mp4')
    await executeRenderPlan(buildRenderPlan(p, ENC, opts(), { workDir: path.join(dir, 'work-bg'), fontsDir: fonts, output: out }))
    const right = pixel(out, 1, 600, 180)
    expect(right[1]).toBeGreaterThan(200)
    expect(right[0]).toBeLessThan(60)
    // Left half keeps the original picture (testsrc2 there is not pure green).
    const left = pixel(out, 1, 40, 300)
    expect(Math.abs(left[1] - 255) + left[0] + left[2]).toBeGreaterThan(80)

    // Remove: whatever is below (here the red project background) shows through on the right.
    c.background = { mode: 'remove', amount: 0, color: '#000000' }
    p.settings.background = '#ff0000'
    const out2 = path.join(dir, 'bg2.mp4')
    await executeRenderPlan(buildRenderPlan(p, ENC, opts(), { workDir: path.join(dir, 'work-bg2'), fontsDir: fonts, output: out2 }))
    const r2 = pixel(out2, 1, 600, 180)
    expect(r2[0]).toBeGreaterThan(200)
    expect(r2[1]).toBeLessThan(60)

    // Blur renders too.
    c.background = { mode: 'blur', amount: 30, color: '#000000' }
    await executeRenderPlan(buildRenderPlan(p, ENC, opts(), { workDir: path.join(dir, 'work-bg3'), fontsDir: fonts, output: path.join(dir, 'bg3.mp4') }))
  }, 120000)
})
