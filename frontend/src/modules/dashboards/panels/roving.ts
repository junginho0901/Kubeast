import { useRef, useState, type KeyboardEvent } from 'react'

/** The index a key moves the focus to among the marks that have a menu (`listed[i]`), from `from`: the next or previous one, the first or last; null for a key that moves nothing or when no other mark is there. */
export function rovingTarget(listed: readonly boolean[], from: number, key: string): number | null {
  const marks = listed.flatMap((on, i) => (on ? [i] : []))
  if (marks.length === 0) return null
  const at = marks.indexOf(from)
  if (key === 'Home') return marks[0]
  if (key === 'End') return marks[marks.length - 1]
  if (key === 'ArrowRight' || key === 'ArrowDown') return marks[Math.min(marks.length - 1, at + 1)]
  if (key === 'ArrowLeft' || key === 'ArrowUp') return marks[Math.max(0, at - 1)]
  return null
}

/** The tab a key chooses among `n` tabs from tab `from`: left and right go round, Home and End to the ends; null for any other key. */
export function tabTarget(key: string, from: number, n: number): number | null {
  return key === 'ArrowRight' ? (from + 1) % n : key === 'ArrowLeft' ? (from + n - 1) % n : key === 'Home' ? 0 : key === 'End' ? n - 1 : null
}

/** Whether a key opens a mark's menu. */
export const opensMenu = (key: string): boolean => key === 'Enter' || key === ' '

/** One Tab stop for a row of marks: the mark last focused (else the first with a menu) takes `tabIndex` 0 and the others -1, and the arrow keys, Home and End move the focus among the marks that have a menu. */
export function useRoving(listed: readonly boolean[]) {
  const nodes = useRef<(Element | null)[]>([])
  const [last, setLast] = useState(0)
  const current = listed[last] ? last : listed.indexOf(true)
  return {
    tabIndex: (i: number) => (i === current ? 0 : -1),
    ref: (i: number) => (el: Element | null) => { nodes.current[i] = el },
    onFocus: (i: number) => () => setLast(i),
    /** the handler of mark `i`'s keys; `open` is called for Enter and Space */
    onKey: (i: number, open: (e: KeyboardEvent<Element>) => void) => (e: KeyboardEvent<Element>) => {
      if (opensMenu(e.key)) {
        e.preventDefault()
        open(e)
        return
      }
      const to = rovingTarget(listed, i, e.key)
      if (to === null) return
      e.preventDefault()
      setLast(to)
      ;(nodes.current[to] as { focus?: () => void } | null)?.focus?.()
    },
  }
}
