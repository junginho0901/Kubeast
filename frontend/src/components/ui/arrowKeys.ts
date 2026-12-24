import type { KeyboardEvent } from 'react'

/** The item an arrow, Home or End key moves to, skipping disabled ones; null for any other key. */
export function nextIndex(key: string, current: number, enabled: boolean[], vertical = false): number | null {
  const open = enabled.flatMap((ok, i) => (ok ? [i] : []))
  if (open.length === 0) return null
  if (key === 'Home') return open[0]
  if (key === 'End') return open[open.length - 1]
  if (key === 'ArrowRight' || (vertical && key === 'ArrowDown')) return open.find((i) => i > current) ?? open[0]
  if (key === 'ArrowLeft' || (vertical && key === 'ArrowUp')) return [...open].reverse().find((i) => i < current) ?? open[open.length - 1]
  return null
}

/** `manual`: an arrow only moves the focus, and Enter, Space or a click opens (WAI-ARIA APG, manual activation) */
export type Activation = 'automatic' | 'manual'

/** Moves the focus along the items of a group and, unless activation is manual, presses the one it lands on. */
export function pressByArrow(e: KeyboardEvent<HTMLElement>, selector: string, vertical = false, activation: Activation = 'automatic') {
  if (e.altKey || e.ctrlKey || e.metaKey) return
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(selector)]
  const current = items.indexOf(e.target as HTMLButtonElement)
  if (current < 0) return
  const next = nextIndex(e.key, current, items.map((item) => !item.disabled), vertical)
  if (next === null) return
  e.preventDefault()
  items[next].focus()
  if (activation === 'automatic') items[next].click()
}
