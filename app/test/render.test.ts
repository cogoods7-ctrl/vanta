import { execFileSync } from 'node:child_process'
import { mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { createProject, newMediaClip, newTextClip, type Asset } from '@shared/model'
import { buildRenderPlan, planChunks } from '@shared/render'
import { removeRanges } from '@shared/timeline'
import { executeRenderPlan, ffmpegPath, probe, waveform, detectSilence, makeThumbStrip } from '../src/main/ffmpeg'

const dir = path.join(process.env.VANTA_TEST_DIR ?? tmpdir(), 'vanta-render-test')
const src = path.join(dir, 'src.mp4')
const fonts = path.resolve(__dirname, '../resources/fonts')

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
    p.clips.push(main, pip, txt)
    p.captions.enabled = true
    p = removeRanges(p, [[4, 6], [8, 9]])
    const plan = buildRenderPlan(p, { videoEncoder: 'libx264', bitrateMbps: 8, crf: 23, audioBitrateK: 160 },
      { workDir: path.join(dir, 'work'), fontsDir: fonts, output: path.join(dir, 'out.mp4') })
    expect(plan.duration).toBeCloseTo(9, 1)
    expect(plan.assContent).toContain('TESTING')
    let last = 0
    await executeRenderPlan(plan, path.join(dir, 'work'), { onProgress: (x) => (last = x.progress) })
    expect(last).toBe(1)
    const out = await probe(path.join(dir, 'out.mp4'))
    expect(out.width).toBe(540)
    expect(out.height).toBe(960)
    expect(out.hasAudio).toBe(true)
    expect(out.duration).toBeCloseTo(9, 0)
    // frame at 1.2s should have caption pixels; dump for manual inspection
    execFileSync(ffmpegPath, ['-y', '-ss', '1.3', '-i', path.join(dir, 'out.mp4'), '-frames:v', '1', path.join(dir, 'frame.png')])
  })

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
})
