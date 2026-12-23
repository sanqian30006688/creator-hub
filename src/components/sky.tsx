'use client'
import { useEffect, useRef } from 'react'

// Orthographic projection of a tilted dot globe. All stars share a deterministic seed.
export function Sky() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const c = ctx
    c.setTransform(2, 0, 0, 2, 0, 0)
    c.clearRect(0, 0, 840, 300)
    let seed = 71
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    function glow(x: number, y: number, r: number, color: string) {
      const g = c.createRadialGradient(x, y, 0, x, y, r)
      g.addColorStop(0, color)
      g.addColorStop(1, 'rgba(103,65,246,0)')
      c.fillStyle = g
      c.fillRect(x - r, y - r, 2 * r, 2 * r)
    }
    function star(x: number, y: number, r: number) {
      glow(x, y, 6 * r, '#a785ffaa')
      c.fillStyle = '#f3eeff'
      c.beginPath()
      c.moveTo(x, y - r * 1.35)
      c.quadraticCurveTo(x + 0.1 * r, y - 0.1 * r, x + r, y)
      c.quadraticCurveTo(x + 0.1 * r, y + 0.1 * r, x, y + 1.35 * r)
      c.quadraticCurveTo(x - 0.1 * r, y + 0.1 * r, x - r, y)
      c.quadraticCurveTo(x - 0.1 * r, y - 0.1 * r, x, y - r * 1.35)
      c.fill()
    }
    glow(510, 190, 300, '#6c46ca53')
    glow(450, 110, 181, '#744ee74d')
    for (let i = 0; i < 640; i++) {
      const x = rand() * 840,
        y = rand() * 300,
        r = rand()
      c.fillStyle = `rgba(208,198,255,${rand() * 0.75})`
      c.fillRect(x, y, r * 1.8, r * 1.8)
    }
    const cx = 516,
      cy = 188,
      R = 136
    function orbit(angle: number, rx: number, ry: number, front: boolean) {
      c.save()
      c.translate(cx, cy)
      c.rotate(angle)
      c.lineWidth = 0.9
      const g = c.createLinearGradient(-rx, 0, rx, 0)
      g.addColorStop(0, '#a995ff20')
      g.addColorStop(0.27, front ? '#bdacffcc' : '#9974ff6a')
      g.addColorStop(0.73, front ? '#c6b7ffaa' : '#aa8cff6a')
      g.addColorStop(1, '#aa88ff33')
      c.strokeStyle = g
      c.beginPath()
      c.ellipse(0, 0, rx, ry, 0, front ? 0 : Math.PI, front ? Math.PI : 2 * Math.PI)
      c.stroke()
      c.restore()
    }
    const rings = [
      [0.34, 307, 67],
      [-0.29, 326, 50],
      [-0.54, 242, 82],
      [-0.18, 426, 115],
    ]
    rings.forEach(([a, x, y]) => orbit(a, x, y, false))
    c.save()
    c.beginPath()
    c.arc(cx, cy, R, 0, Math.PI * 2)
    c.clip()
    c.fillStyle = '#100e24'
    c.fillRect(cx - R, cy - R, R * 2, R * 2)
    const light = c.createRadialGradient(cx + 45, cy + 70, 25, cx + 22, cy + 37, R + 48)
    light.addColorStop(0, '#0c0b1900')
    light.addColorStop(0.56, '#48288744')
    light.addColorStop(0.86, '#8658f198')
    light.addColorStop(1, '#e0caff')
    c.fillStyle = light
    c.fillRect(cx - R, cy - R, R * 2, R * 2)
    for (let j = -52; j <= 52; j++) {
      const t = (j * Math.PI) / 104,
        rr = Math.cos(t),
        n = Math.round(230 * rr)
      for (let i = 0; i < n; i++) {
        const a = (i * 2 * Math.PI) / n + 0.4 * t,
          s = rr * Math.cos(a),
          v = rr * Math.sin(a),
          u = Math.sin(t)
        const h = u * 0.91 - v * 0.414,
          z = v * 0.91 + u * 0.414
        if (z < 0) continue
        const x = cx + (s * 0.895 + h * 0.446) * R,
          y = cy + (h * 0.895 - s * 0.446) * R
        const k = Math.sin(5 * a + t) + Math.sin(9 * t + 3 * a) + Math.sin(19 * t - 4 * a) * 0.35
        const intensity = Math.max(
          0,
          Math.min(1, 0.25 + k * 0.14 + (1 - z) * 0.56 - (y - cy) * 0.002 + rand() * 0.17),
        )
        c.fillStyle = `rgba(${Math.round(170 + intensity * 65)},${Math.round(135 + intensity * 70)},255,${intensity})`
        c.beginPath()
        c.arc(x, y, 0.4 + intensity * 0.83, 0, Math.PI * 2)
        c.fill()
      }
    }
    c.restore()
    c.beginPath()
    c.arc(cx, cy, R, 0, 2 * Math.PI)
    c.lineWidth = 1
    c.strokeStyle = '#cfbeff66'
    c.stroke()
    rings.forEach(([a, x, y]) => orbit(a, x, y, true))
    for (const [j, t, r] of [
      [0, 3.35, 5],
      [0, 2.38, 3.5],
      [1, 5.85, 5],
      [1, 2.58, 4],
      [2, 5.25, 4],
      [3, 4.04, 3],
      [2, 1.19, 3],
    ]) {
      const [a, w, h] = rings[j],
        x = cx + w * Math.cos(t) * Math.cos(a) - h * Math.sin(t) * Math.sin(a),
        y = cy + w * Math.cos(t) * Math.sin(a) + h * Math.sin(t) * Math.cos(a)
      glow(x, y, r * 6, '#b994ffee')
      c.beginPath()
      c.arc(x, y, r, 0, 7)
      c.fillStyle = '#e3d8ff'
      c.fill()
    }
    star(298, 105, 7)
    star(668, 143, 9)
    star(425, 86, 5)
    star(178, 171, 4)
    star(552, 160, 4)
    star(750, 67, 3)
  }, [])
  return <canvas className="sky" ref={ref} width={1680} height={600} aria-hidden />
}
