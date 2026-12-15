'use client'
// Rotating dotted globe with an orange/blue rim glow and feature "location tags" pinned to it.
import { useEffect, useRef } from 'react'

const TAGS = [
  { label: 'CAPTIONS', sub: 'WORD-SYNCED', lat: 38, lon: -20 },
  { label: 'PAUSES', sub: '−7.2 S', lat: 12, lon: 35 },
  { label: 'REFRAME', sub: '16:9 → 9:16', lat: -18, lon: -5 },
  { label: 'KEYFRAMES', sub: 'EASE IN-OUT', lat: 52, lon: 70 },
  { label: 'COLOUR', sub: 'TEAL & ORANGE', lat: -40, lon: 45 },
  { label: 'LOUDNESS', sub: '−14 LUFS', lat: 25, lon: 120 },
  { label: 'CHAT', sub: '“MAKE IT PUNCHY”', lat: -8, lon: 160 }
]

export function Globe() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const tags = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    const c = canvas.current!
    const ctx = c.getContext('2d')!
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // Fibonacci sphere, thinned by a noise "landmass" mask so it reads as a globe.
    const N = 4200
    const pts: [number, number, number][] = []
    const golden = Math.PI * (3 - Math.sqrt(5))
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2
      const r = Math.sqrt(1 - y * y)
      const th = golden * i
      const x = Math.cos(th) * r
      const z = Math.sin(th) * r
      const land = Math.sin(x * 3.1 + 1.3) * Math.cos(y * 2.7 - 0.4) + Math.sin(z * 4.3 + y * 1.7) * 0.6
      if (land > -0.15) pts.push([x, y, z])
    }
    let raf = 0
    let w = 0
    let h = 0
    let dpr = 1
    const resize = (): void => {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      w = c.clientWidth
      h = c.clientHeight
      c.width = w * dpr
      c.height = h * dpr
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(c)
    const tilt = -0.32
    const t0 = performance.now()
    const draw = (now: number): void => {
      const rot = reduce ? 0.6 : 0.6 + ((now - t0) / 1000) * 0.06
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const R = Math.min(w, h) * 0.37
      const cx = w * 0.5
      const cy = h * 0.5
      // Atmosphere: warm rim top-left, cool rim bottom-right.
      const warm = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.7, cx, cy, R * 1.25)
      warm.addColorStop(0, 'rgba(255,120,30,0)')
      warm.addColorStop(0.72, 'rgba(255,120,30,0.38)')
      warm.addColorStop(1, 'rgba(255,120,30,0)')
      ctx.fillStyle = warm
      ctx.beginPath()
      ctx.arc(cx, cy, R * 1.25, Math.PI * 0.75, Math.PI * 1.85)
      ctx.lineTo(cx, cy)
      ctx.fill()
      const cool = ctx.createRadialGradient(cx + R * 0.3, cy + R * 0.3, R * 0.7, cx, cy, R * 1.25)
      cool.addColorStop(0, 'rgba(40,110,255,0)')
      cool.addColorStop(0.74, 'rgba(40,110,255,0.5)')
      cool.addColorStop(1, 'rgba(40,110,255,0)')
      ctx.fillStyle = cool
      ctx.beginPath()
      ctx.arc(cx, cy, R * 1.25, -Math.PI * 0.2, Math.PI * 0.8)
      ctx.lineTo(cx, cy)
      ctx.fill()
      // Body
      const body = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.1, cx, cy, R)
      body.addColorStop(0, '#0b0d14')
      body.addColorStop(1, '#030407')
      ctx.fillStyle = body
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2)
      ctx.fill()
      // Rim lines
      ctx.lineWidth = 1.5
      ctx.strokeStyle = 'rgba(255,140,50,0.9)'
      ctx.beginPath()
      ctx.arc(cx, cy, R, Math.PI * 0.95, Math.PI * 1.6)
      ctx.stroke()
      ctx.strokeStyle = 'rgba(70,140,255,0.95)'
      ctx.beginPath()
      ctx.arc(cx, cy, R, -Math.PI * 0.05, Math.PI * 0.62)
      ctx.stroke()
      // Dots
      const cr = Math.cos(rot)
      const sr = Math.sin(rot)
      const ct = Math.cos(tilt)
      const st = Math.sin(tilt)
      for (const [x0, y0, z0] of pts) {
        const x1 = x0 * cr + z0 * sr
        const z1 = -x0 * sr + z0 * cr
        const y2 = y0 * ct - z1 * st
        const z2 = y0 * st + z1 * ct
        if (z2 < 0) continue
        const a = 0.22 + z2 * 0.7
        ctx.fillStyle = `rgba(210,220,255,${a})`
        ctx.fillRect(cx + x1 * R - 0.8, cy + y2 * R - 0.8, 1.6, 1.6)
      }
      // Tags
      TAGS.forEach((t, i) => {
        const el = tags.current[i]
        if (!el) return
        const la = (t.lat * Math.PI) / 180
        const lo = (t.lon * Math.PI) / 180
        const x0 = Math.cos(la) * Math.sin(lo)
        const y0 = -Math.sin(la)
        const z0 = Math.cos(la) * Math.cos(lo)
        const x1 = x0 * cr + z0 * sr
        const z1 = -x0 * sr + z0 * cr
        const y2 = y0 * ct - z1 * st
        const z2 = y0 * st + z1 * ct
        const px = cx + x1 * R
        const py = cy + y2 * R
        const vis = Math.max(0, Math.min(1, (z2 - 0.05) * 4))
        el.style.transform = `translate(${px}px, ${py}px)`
        el.style.opacity = String(vis)
        if (vis > 0) {
          ctx.fillStyle = `rgba(255,110,40,${vis})`
          ctx.beginPath()
          ctx.arc(px, py, 3, 0, Math.PI * 2)
          ctx.fill()
          ctx.fillStyle = `rgba(255,110,40,${vis * 0.25})`
          ctx.beginPath()
          ctx.arc(px, py, 8, 0, Math.PI * 2)
          ctx.fill()
        }
      })
      if (!reduce && visible) raf = requestAnimationFrame(draw)
    }
    // Only animate while the globe is on screen.
    let visible = true
    const io = new IntersectionObserver(([e]) => {
      const was = visible
      visible = e.isIntersecting
      if (visible && !was && !reduce) raf = requestAnimationFrame(draw)
    })
    io.observe(c)
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      io.disconnect()
    }
  }, [])

  return (
    <div className="globe" aria-hidden>
      <canvas ref={canvas} />
      {TAGS.map((t, i) => (
        <div key={t.label} ref={(el) => { tags.current[i] = el }} className="globe-tag">
          <span>{t.label}</span>
          <em>{t.sub}</em>
        </div>
      ))}
    </div>
  )
}
