import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { LayerContext, scrollMovesButton } from '@/hooks/menuLayer'
import { clipOf, LIST_EDGE_GAP, LIST_MIN_HEIGHT, placeList } from '../dropdownPick'
import { swallowNextClick } from './swallowClick'

const EDGE = 8
const GAP = 4
const MAX_HEIGHT = 480
// less room than this above the Dock, for a box that needs more, and it is drawn over the Dock instead
const MIN_ROOM = 96
const OVER_DOCK = 1101

export interface AnchorRect { top: number; bottom: number; left: number; right: number }

export interface Placement { top: number; left: number; maxHeight: number; side: 'top' | 'bottom' }

/** The height a box opened on the page is placed in: down to the Dock's top edge (null: no Dock on the screen), or the
 * whole window and over the Dock where the anchor is under that edge or neither side of it has room. */
export function heightAboveDock(anchor: { top: number; bottom: number }, ownHeight: number, windowHeight: number, dockTop: number | null): { height: number; over: boolean } {
  if (dockTop === null) return { height: windowHeight, over: false }
  const room = Math.max(dockTop - anchor.bottom - GAP - EDGE, anchor.top - GAP - EDGE)
  const over = anchor.top >= dockTop || room < Math.min(ownHeight, MIN_ROOM)
  return { height: over ? windowHeight : dockTop, over }
}

// the Dock's box as drawn: its Taskbar alone when minimized, no height on a kiosk screen
function dockTop(): number | null {
  const box = globalThis.document?.querySelector?.('[data-dock]')?.getBoundingClientRect()
  return box && box.height > 0 ? box.top : null
}

// the width a box opened on the page has: up to where the Split begins (the page keeps --app-split-w free of it); the
// whole window with no Split, and for an anchor standing in it. onPage: not in a drawer or a modal, which are above it
export function widthBesideSplit(left: number, onPage: boolean): number {
  const split = onPage ? parseFloat(globalThis.document?.documentElement?.style?.getPropertyValue?.('--app-split-w') || '') || 0 : 0
  const edge = window.innerWidth - split
  return left < edge ? edge : window.innerWidth
}

/** The room of a list opened under a field, what Select, SuggestInput, NamespacePicker and the popover panels take:
 * on the page the window down to the Dock's top edge; the whole window in a drawer or a modal (both above the Dock),
 * with no Dock, and for a field in the Dock or under its edge. dock: a Dock is on the screen, so a list may have to
 * open another way than down. width: up to the Split's left edge, the same way. */
export function useListRoom(): (field: Element) => { height: number; width: number; dock: boolean } {
  const onPage = useContext(LayerContext) === null
  return useCallback((field: Element) => {
    const top = onPage ? dockTop() : null
    // a field with no box of its own (none drawn) is read as at the left edge
    const at = field.getBoundingClientRect?.()
    return { height: top !== null && at && at.top < top ? top : window.innerHeight, width: widthBesideSplit(at?.left ?? 0, onPage), dock: top !== null }
  }, [onPage])
}

const DOWN: ReturnType<typeof placeList> = { side: 'down', maxHeight: null }

/** The side and height of an open list kept in its field's flow. auto: the side follows the room even with no Dock;
 * else it opens downward until a Dock is on the screen. rows: the list is measured again as their number changes. */
export function useListPlace(open: boolean, box: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, auto: boolean, rows: number, minHeight?: number) {
  const room = useListRoom()
  const [placed, setPlaced] = useState(DOWN)
  useLayoutEffect(() => {
    if (!open || !box.current || !list.current) return
    const { height, width, dock } = room(box.current)
    setPlaced(auto || dock ? placeList(box.current.getBoundingClientRect(), clipOf(box.current, { height }), list.current.scrollHeight, minHeight) : DOWN)
    // a list wider than its field would reach under the Split: it moves left by what would be hidden
    const { style, offsetWidth } = list.current
    if (!style) return
    const over = width < window.innerWidth ? Math.ceil(box.current.getBoundingClientRect().left + offsetWidth - (width - LIST_EDGE_GAP)) : 0
    if (over > 0 || style.translate) style.translate = over > 0 ? `${-over}px` : ''
  }, [open, box, list, auto, rows, minHeight, room])
  return placed
}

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
  const [place, setPlace] = useState<(Placement & { over: boolean }) | null>(null)
  // a drawer or a modal is above the Dock already
  const onPage = useContext(LayerContext) === null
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
      const own = { width: el.offsetWidth, height: el.scrollHeight }
      const room = heightAboveDock(anchor, own.height, window.innerHeight, onPage ? dockTop() : null)
      const next = { ...placeAnchored(anchor, own, { width: widthBesideSplit(anchor.left, onPage), height: room.height }, align, prefer, gap, cap), over: room.over }
      setPlace((was) => (was && was.top === next.top && was.left === next.left && was.maxHeight === next.maxHeight && was.side === next.side && was.over === next.over ? was : next))
    }
    put()
    // content that arrives late would otherwise grow a box above its button over that button
    if (typeof ResizeObserver === 'undefined') return
    const sizes = new ResizeObserver(put)
    sizes.observe(el)
    for (const child of el.children ?? []) sizes.observe(child)
    return () => sizes.disconnect()
  }, [open, anchorRef, left, right, top, bottom, align, prefer, gap, matchWidth, cap, onPage])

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
    ? { position: 'fixed', top: place.top, left: place.left, maxHeight: place.maxHeight, ...(place.over ? { zIndex: OVER_DOCK } : {}) }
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
  const room = useListRoom()
  const [place, setPlace] = useState('top-full mt-1 left-0')
  useLayoutEffect(() => {
    if (!open || !box.current || !panel.current) return
    const { height, width, dock } = room(box.current)
    const anchor = box.current.getBoundingClientRect()
    const clip = clipOf(box.current, { height })
    let tall = panel.current.offsetHeight
    // with a Dock on the screen a panel neither side holds is cut to the larger one and scrolls
    const most = Math.max(LIST_MIN_HEIGHT, clip.bottom - anchor.bottom - LIST_EDGE_GAP, anchor.top - clip.top - LIST_EDGE_GAP)
    if (dock && tall > most) {
      tall = most
      Object.assign(panel.current.style, { maxHeight: `${most}px`, overflowY: 'auto' })
    }
    setPlace(popoverClasses(anchor, clip, { width: panel.current.offsetWidth, height: tall }, width))
  }, [open, box, panel, room])
  return place
}
