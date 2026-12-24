import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { scrollMovesButton } from '@/hooks/menuLayer'
import { clipOf, LIST_EDGE_GAP } from '../dropdownPick'
import { swallowNextClick } from './swallowClick'

const EDGE = 8
const GAP = 4
const MAX_HEIGHT = 480

export interface AnchorRect { top: number; bottom: number; left: number; right: number }

export interface Placement { top: number; left: number; maxHeight: number; side: 'top' | 'bottom' }

/** Below the anchor, above it when there is more room there, kept 8px inside the window. */
export function placeAnchored(
  anchor: AnchorRect,
  own: { width: number; height: number },
  view: { width: number; height: number },
  align: 'start' | 'center' | 'end' = 'start',
  prefer: 'top' | 'bottom' = 'bottom',
  gap = GAP,
  cap = MAX_HEIGHT,
): Placement {
  const below = view.height - anchor.bottom - gap - EDGE
  const above = anchor.top - gap - EDGE
  const fits = (room: number) => Math.min(own.height, cap) <= room
  const side = prefer === 'bottom'
    ? (fits(below) || below >= above ? 'bottom' : 'top')
    : (fits(above) || above >= below ? 'top' : 'bottom')
  const maxHeight = Math.max(0, Math.min(cap, side === 'bottom' ? below : above))
  const height = Math.min(own.height, maxHeight)
  const wanted = align === 'start' ? anchor.left : align === 'end' ? anchor.right - own.width : (anchor.left + anchor.right - own.width) / 2
  return {
    top: side === 'bottom' ? anchor.bottom + gap : anchor.top - gap - height,
    left: Math.max(EDGE, Math.min(view.width - own.width - EDGE, wanted)),
    maxHeight,
    side,
  }
}

export interface AnchoredOptions {
  // the box is never narrower than the button it opened from (a list under a field)
  matchWidth?: boolean
  // a press outside only closes: its click goes no further (a menu)
  swallow?: boolean
  anchorRef?: RefObject<Element | null>
  // a point or a rect to hang from instead of the anchor's own (a context menu)
  at?: { x: number; y: number } | AnchorRect
  // what it was opened from when no button did: a scroll that moves it closes the box
  from?: Element | null
  align?: 'start' | 'center' | 'end'
  prefer?: 'top' | 'bottom'
  gap?: number
  // true: closed from under the keys, so the focus goes back to what opened it
  onClose: (restoreFocus?: boolean) => void
  open: boolean
  // the tallest the box may be before it scrolls; the window's room always bounds it
  cap?: number
}

/**
 * The place of a box opened from an anchor, and what closes it: a press outside both, a scroll that moves the anchor,
 * a change of the window's size. `pressed` says the close came from a press, so the focus stays where it pressed.
 */
export function useAnchored({ anchorRef, at, from, align, prefer, gap, onClose, open, swallow, matchWidth, cap }: AnchoredOptions) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<Placement | null>(null)
  const pressed = useRef(false)
  const left = at && ('x' in at ? at.x : at.left)
  const right = at && ('x' in at ? at.x : at.right)
  const top = at && ('x' in at ? at.y : at.top)
  const bottom = at && ('x' in at ? at.y : at.bottom)

  useLayoutEffect(() => {
    const el = ref.current
    if (!open || !el) return
    const anchor = left !== undefined && right !== undefined && top !== undefined && bottom !== undefined
      ? { top, bottom, left, right }
      : anchorRef?.current?.getBoundingClientRect()
    if (!anchor) return
    // offset sizes: the opening animation scales the box, which a bounding rect would read
    const put = () => {
      const wide = anchor.right - anchor.left
      if (matchWidth && wide > el.offsetWidth) el.style.minWidth = `${Math.min(wide, window.innerWidth - 2 * EDGE)}px`
      const next = placeAnchored(anchor, { width: el.offsetWidth, height: el.scrollHeight }, { width: window.innerWidth, height: window.innerHeight }, align, prefer, gap, cap)
      setPlace((was) => (was && was.top === next.top && was.left === next.left && was.maxHeight === next.maxHeight && was.side === next.side ? was : next))
    }
    put()
    // content that arrives late would otherwise grow a box above its button over that button
    if (typeof ResizeObserver === 'undefined') return
    const sizes = new ResizeObserver(put)
    sizes.observe(el)
    for (const child of el.children ?? []) sizes.observe(child)
    return () => sizes.disconnect()
  }, [open, anchorRef, left, right, top, bottom, align, prefer, gap, matchWidth, cap])

  useEffect(() => {
    if (!open) return
    pressed.current = false
    const inside = (node: Node) => ref.current?.contains(node) || anchorRef?.current?.contains(node)
    const press = (e: MouseEvent) => {
      if (inside(e.target as Node)) return
      pressed.current = true
      // the anchor is inside, so its own press still reaches it and toggles the box shut
      if (swallow && !e.button) swallowNextClick(window)
      onClose(false)
    }
    const away = () => onClose(!!ref.current?.contains(document.activeElement))
    const scroll = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return
      if (scrollMovesButton(e.target, anchorRef?.current ?? from ?? null)) away()
    }
    document.addEventListener('mousedown', press)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', away)
    return () => {
      document.removeEventListener('mousedown', press)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', away)
    }
  }, [open, anchorRef, from, onClose, swallow])

  const style: CSSProperties = place
    ? { position: 'fixed', top: place.top, left: place.left, maxHeight: place.maxHeight }
    : { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }
  return { ref, style, side: place?.side ?? prefer ?? 'bottom', placed: place !== null, pressed }
}

// A panel kept in the flow of its field (DatePicker, TimePicker): placed by classes, not on the window.
/** The side an opened panel takes: below unless only above has the room, from the left unless it would leave the screen. */
export function popoverClasses(anchor: { top: number; bottom: number; left: number }, clip: { top: number; bottom: number }, panel: { width: number; height: number }, screenWidth: number): string {
  const up = clip.bottom - anchor.bottom - LIST_EDGE_GAP < panel.height && anchor.top - clip.top - LIST_EDGE_GAP >= panel.height
  const end = anchor.left + panel.width + LIST_EDGE_GAP > screenWidth
  return `${up ? 'bottom-full mb-1' : 'top-full mt-1'} ${end ? 'right-0' : 'left-0'}`
}

export function usePopoverPlace(open: boolean, box: RefObject<HTMLElement | null>, panel: RefObject<HTMLElement | null>): string {
  const [place, setPlace] = useState('top-full mt-1 left-0')
  useLayoutEffect(() => {
    if (!open || !box.current || !panel.current) return
    setPlace(popoverClasses(box.current.getBoundingClientRect(), clipOf(box.current, { height: window.innerHeight }), { width: panel.current.offsetWidth, height: panel.current.offsetHeight }, window.innerWidth))
  }, [open, box, panel])
  return place
}
