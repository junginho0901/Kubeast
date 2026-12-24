import { useEffect, useReducer, useRef } from 'react'

// A dashboard's automatic refresh moves every panel's range at one moment, so every panel on the screen would read at
// once. Each panel takes the new range a little later than the one before it: the refresh's spread (half its period, at
// most 5 s) divided by the number of panels on the screen, in the order they came on it. A person's own change (another
// range, a variable, the Refresh button) is taken at once, and each panel waits on its own timer, so one that fails stops no other.

export const MAX_SPREAD_MS = 5000

const onScreen = new Map<string, string[]>()

/** Tells that the panel is near the screen while it is, and takes it back when it is not. */
export function useOnScreen(dashboard: string | undefined, name: string, near: boolean): void {
  useEffect(() => {
    if (dashboard === undefined || !near) return
    const list = onScreen.get(dashboard) ?? []
    onScreen.set(dashboard, [...list, name])
    return () => {
      const rest = (onScreen.get(dashboard) ?? []).filter((n) => n !== name)
      if (rest.length > 0) onScreen.set(dashboard, rest)
      else onScreen.delete(dashboard)
    }
  }, [dashboard, name, near])
}

/** How long the panel waits for a refresh's new range: its place among the panels on the screen times their share of the spread. */
export function staggerDelay(dashboard: string | undefined, name: string, refreshMs: number | undefined): number {
  if (dashboard === undefined || !refreshMs || refreshMs <= 0) return 0
  const list = onScreen.get(dashboard) ?? []
  const place = list.indexOf(name)
  if (place <= 0) return 0
  const spread = Math.min(refreshMs / 2, MAX_SPREAD_MS)
  return Math.round((spread / list.length) * place)
}

interface Timed {
  fromMs: number
  toMs: number
  range?: string
  live?: boolean
}

/** Whether `next` is the refresh moving `used` on: the same range as written, the same length, later, with the refresh on. */
export const isRefreshTick = (used: Timed, next: Timed): boolean =>
  !!next.live && next.range === used.range && next.toMs !== used.toMs && next.toMs - next.fromMs === used.toMs - used.fromMs

/**
 * The context a panel reads with: `next` at once, or, for a refresh's tick, the one before for `delayMs` more. `own`
 * names what a person has changed (the presses of Refresh, the variables' values): a context with another `own` than
 * the one in use is a person's change, never a tick, and is taken at once.
 */
export function useStaggered<T extends Timed>(next: T, delayMs: number, own = ''): T {
  const used = useRef(next)
  const usedOwn = useRef(own)
  const target = useRef(next)
  target.current = next
  const [, again] = useReducer((n: number) => n + 1, 0)
  const waiting = delayMs > 0 && own === usedOwn.current && isRefreshTick(used.current, next)
  if (!waiting) {
    used.current = next
    usedOwn.current = own
  }
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => {
      used.current = target.current
      again()
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [waiting, next.toMs, delayMs])
  return used.current
}
