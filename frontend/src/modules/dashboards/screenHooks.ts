import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'

// What the view reads of the page around a panel: whether the tab is shown (a hidden tab asks nothing), whether a
// panel is near the screen (a panel below asks when it comes near), its width, and whether the person's system draws
// its own colours.

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

/** `on` has been true for `ms` without a break: false at once when it ends, so a quick read never shows what waits for a slow one. */
export function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!on) {
      setLate(false)
      return
    }
    const timer = window.setTimeout(() => setLate(true), ms)
    return () => window.clearTimeout(timer)
  }, [on, ms])
  return on && late
}

/** The tab is shown (Page Visibility); true where there is no document. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== 'hidden', () => true)
}

/** The element is on the screen or within `margin` of it, as it is now: false again when it leaves, true again when it returns. */
export function useNearScreen<T extends Element>(margin = '200px'): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const io = new IntersectionObserver((entries) => {
      // entries come in time order: the last one is where the element is now
      const last = entries[entries.length - 1]
      if (last) setNear(last.isIntersecting)
    }, { rootMargin: margin })
    io.observe(el)
    return () => io.disconnect()
  }, [margin])
  return [ref, near]
}

/**
 * What PanelFrame takes off its own width before it reads: its 1px border on both sides and the body's `px-3` (12px each side).
 * The width a panel reads with is the frame's less this; a test holds it to PanelFrame's classes.
 */
export const PANEL_BODY_INSET = 26

/** The width PanelFrame reads with for a frame `outer` pixels wide (0 stays 0, unmeasured). */
export const panelBodyWidth = (outer: number): number => (outer > 0 ? Math.max(1, outer - PANEL_BODY_INSET) : 0)

/** An element's width inside its padding, the width a ResizeObserver tells (clientWidth alone counts the padding). */
export function contentWidth(el: HTMLElement): number {
  const s = getComputedStyle(el)
  return Math.max(0, Math.round(el.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0)))
}

/** The element's content width in pixels, 0 until it is measured. */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // the same width as the observer's below: another first width reads a panel twice where the two give two steps
    setWidth(contentWidth(el))
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

/** The element's content width and height in pixels, 0 until it is measured. */
export function useBox<T extends HTMLElement>(): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const set = (width: number, height: number) => setBox((b) => (b.width === width && b.height === height ? b : { width, height }))
    set(Math.round(el.clientWidth), Math.round(el.clientHeight))
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => set(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, box]
}

/** The height in pixels of the panel (the nearest `[data-testid=dashboard-panel]`) around the element, 0 until it is measured. */
export function usePanelHeight(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const panel = ref.current?.closest('[data-testid="dashboard-panel"]')
    if (!panel) return
    setHeight(Math.round(panel.getBoundingClientRect().height))
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setHeight(Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height)))
    ro.observe(panel)
    return () => ro.disconnect()
  }, [ref])
  return height
}

function media(query: string) {
  return {
    subscribe(onChange: () => void) {
      if (typeof window === 'undefined' || !window.matchMedia) return () => {}
      const m = window.matchMedia(query)
      m.addEventListener('change', onChange)
      return () => m.removeEventListener('change', onChange)
    },
    get: () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(query).matches,
  }
}

const forced = media('(forced-colors: active)')

/** The person's system draws its own colours (Windows contrast themes): a chart then draws in them. */
export function useForcedColors(): boolean {
  return useSyncExternalStore(forced.subscribe, forced.get, () => false)
}

/**
 * A CSS colour (a token's var(), or a system colour) as the browser resolves it on `host`, for a canvas, which takes
 * no var(): read off a probe element so the colour mode and forced colours both reach the drawing.
 */
export function resolveColor(css: string, host: Element | null): string {
  if (typeof document === 'undefined' || !host) return css
  const probe = document.createElement('span')
  probe.style.color = css
  probe.style.display = 'none'
  host.appendChild(probe)
  const out = getComputedStyle(probe).color
  probe.remove()
  return out || css
}
