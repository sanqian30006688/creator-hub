import { useId } from 'react'
import Link from 'next/link'
import { brand } from '@/domain/brand'

// A neutral mark. Swap in your own here and in src/app/icon.svg.
function Logo() {
  return (
    <svg width="34" height="34" viewBox="0 0 40 40" aria-hidden>
      <path
        d="m20 21 12-11M20 21 7 14m13 7 5 13"
        stroke="#ccbfff"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="20" cy="21" r="7.5" fill="#b7a2ff" />
      <circle cx="32" cy="10" r="4.5" fill="#fff" />
      <circle cx="7" cy="14" r="3.5" fill="#ccbfff" />
      <circle cx="25" cy="34" r="3.5" fill="#ccbfff" />
    </svg>
  )
}
export function HomeLink() {
  return (
    <Link href="/" className="logo" aria-label={brand.name + ' 首页'}>
      <Logo />
      <span>{brand.name}</span>
    </Link>
  )
}
const tones = [
  ['#c0b4fb', '#f7c39a', '#2d243a', '#6f59b8'],
  ['#99d7ce', '#edba91', '#222833', '#2d6a66'],
  ['#efae88', '#a96543', '#322329', '#f2dcad'],
  ['#f5c4e3', '#ffdab5', '#502941', '#8c4987'],
  ['#7fb5ee', '#f6bf92', '#282232', '#394783'],
  ['#a3ceb2', '#d39165', '#633e29', '#377863'],
  ['#ffd6a2', '#fac59f', '#622f26', '#ef7354'],
  ['#e0bdeb', '#ffe4c3', '#2d3038', '#a36cbd'],
  ['#aac5ff', '#e5a277', '#171f38', '#334d9c'],
]
export function Avatar({ id, size = 44 }: { id: string; size?: number }) {
  const n = Number(id.replace(/\D/g, '')) || 1,
    [bg, skin, hair, shirt] = tones[(n - 1) % tones.length]
  const glasses = [1, 5, 8, 9].includes(n),
    long = [4, 5, 7].includes(n)
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className="portrait" aria-hidden>
      <rect width="64" height="64" fill={bg} />
      {long && <path d="M12 51Q2 5 30 6Q54 3 54 38L57 56Z" fill={hair} />}
      <path d="M6 68Q7 46 32 45T59 68" fill={shirt} />
      <path d="M26 39v10q7 9 13-1v-9" fill={skin} />
      <path d="M26 43q9 9 13 0v-5H26" fill="#ae5632" opacity=".42" />
      <g transform={`rotate(${n % 2 === 0 ? 6 : -6} 32 32)`}>
        <circle cx="15" cy="33" r="5" fill={skin} />
        <circle cx="49" cy="33" r="5" fill={skin} />
        <rect x="16" y="10" width="32" height="36" rx="15" fill={skin} />
        {long ? (
          <path d="M14 35Q7 9 30 7q22-1 21 28-6-3-13-20-3 8-24 13" fill={hair} />
        ) : n === 3 || n === 9 ? (
          <path
            d="M14 32 C9 29 6 18 11 17Q7 9 17 10Q18 4 25 6Q31 0 36 6Q44 3 46 10Q58 11 53 21Q55 26 48 33L44 22Q38 24 33 20Q26 25 18 23Z"
            fill={hair}
          />
        ) : (
          <path
            d="M15 33Q7 26 12 17Q7 8 22 9Q32 0 45 7L41 9Q56 12 48 32L43 20Q24 26 20 19L16 33"
            fill={hair}
          />
        )}
        {n === 2 && (
          <>
            <path fill="#313451" d="M11 23Q11 4 29 4Q50 4 50 23Z" />
            <path fill="#464b71" d="M20 20q28-6 36 2q2 4-28 2Z" />
            <path fill="#a4dfd9" d="m31 8 4 4-4 4-4-4Z" />
          </>
        )}
        <g fill="#292434">
          <ellipse cx="26" cy="31.5" rx="1.65" ry="2.35" />
          <ellipse cx="40" cy="31.5" rx="1.65" ry="2.35" />
        </g>
        <path
          d="M23 26q3-2 6 0m8-1q3-1 6 1M30 38q4 4 8-1"
          stroke={hair}
          fill="none"
          strokeLinecap="round"
          strokeWidth="1.65"
        />
        <path d="m33 31 1 4h-2" stroke="#ab5e43" opacity=".65" fill="none" />
        {glasses && (
          <g stroke={hair} fill="none" strokeWidth="1.75">
            <circle cx="25" cy="31.5" r="6.5" />
            <circle cx="41" cy="31.5" r="6.5" />
            <path d="M31 31h4M15 29l4 1m28 0 3-1" />
          </g>
        )}
        {n === 1 && (
          <path d="M13 20Q13 2 32 3Q50 3 50 19" stroke="#f3efff" strokeWidth="3" fill="none" />
        )}
        {n === 1 && (
          <>
            <rect x="9" y="22" width="8" height="15" rx="4" fill="#f3efff" />
            <rect x="47" y="22" width="7" height="15" rx="4" fill="#f3efff" />
          </>
        )}
      </g>
      <path d="M20 49q11 16 24 0" stroke="#ffffff" strokeWidth="2.5" opacity=".42" fill="none" />
    </svg>
  )
}
export function Trend({ values }: { values: number[] }) {
  const id = useId()
  if (values.length < 5 || !Math.max(...values)) return null
  const low = Math.min(...values),
    range = Math.max(...values) - low || 1
  const points = values.map((n, i) => [(i * 66) / (values.length - 1), 22 - (18 * (n - low)) / range])
  const path = points
    .map(([x, y], i) => (i ? `L${x.toFixed(1)} ${y.toFixed(1)}` : `M0 ${y.toFixed(1)}`))
    .join('')
  return (
    <svg
      className="trend"
      width="66"
      height="26"
      viewBox="0 0 66 26"
      role="img"
      aria-label="近期常规帖曝光变化"
    >
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="#9982ff" stopOpacity=".33" />
          <stop offset="1" stopColor="#9982ff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + 'V26H0Z'} fill={`url(#${id})`} />
      <path
        d={path}
        fill="none"
        stroke="#a38aff"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
    </svg>
  )
}
