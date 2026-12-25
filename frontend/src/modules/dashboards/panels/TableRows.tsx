import { Fragment, useEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { ariaRowIndexAt, nextRowOf, pageStepOf, tabStopOf } from './tableVirtual'

// What a row takes from the body that draws it: the props of its tr (the place in the tab order, the key moves, the row number
// of a long table) and the row number of the nested row under it.
export interface RowNav {
  rowProps: HTMLAttributes<HTMLTableRowElement> & { ref: (el: HTMLTableRowElement | null) => void; 'data-row-index': number }
  nestedIndex: number | undefined
}

interface Props<R extends { key: string }> {
  shown: readonly R[]
  /** only the rows in view are drawn, each with its nested row in a tbody of its own */
  virtual: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  headRef: RefObject<HTMLTableSectionElement | null>
  footRef: RefObject<HTMLTableSectionElement | null>
  hasHeader: boolean
  spanCount: number
  rowHeight: number
  /** the shown indexes of the rows whose nested table is open, ascending */
  openRows: readonly number[]
  draw: (row: R, index: number, nav: RowNav) => ReactNode
}

// The body of a table panel. The window over a long table and the row the keys stand on are state of this part alone, so a
// scroll or a key press draws these rows again and not the panel's view, filters, sort and footer.
export default function TableRows<R extends { key: string }>({ shown, virtual, scrollRef, headRef, footRef, hasHeader, spanCount, rowHeight, openRows, draw }: Props<R>) {
  const [activeAt, setActiveAt] = useState(0)
  const [bars, setBars] = useState({ head: 0, foot: 0 })
  // the sticky header's and footer's heights, measured again when either resizes (a wrapped column title, a font that loads); a short table has
  // no window to keep them in, so the scroll box itself keeps a focused row clear of them
  useEffect(() => {
    const box = scrollRef.current
    const measure = () => {
      const head = headRef.current?.offsetHeight ?? 0
      const foot = footRef.current?.offsetHeight ?? 0
      setBars((b) => (b.head === head && b.foot === foot ? b : { head, foot }))
      if (box && !virtual) { box.style.scrollPaddingTop = `${head}px`; box.style.scrollPaddingBottom = `${foot}px` }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    if (headRef.current) watch.observe(headRef.current)
    if (footRef.current) watch.observe(footRef.current)
    return () => {
      watch.disconnect()
      if (box) { box.style.scrollPaddingTop = ''; box.style.scrollPaddingBottom = '' }
    }
  }, [scrollRef, headRef, footRef, hasHeader, virtual, shown.length])
  // the scroll box is the parent's, attached after this part's first draw: one more draw lets the window find it and listen
  const [, setAttached] = useState(false)
  useEffect(() => setAttached(true), [])
  const virtualizer = useVirtualizer({
    enabled: virtual,
    count: virtual ? shown.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    initialRect: { width: 0, height: 480 },
    scrollMargin: bars.head,
    scrollPaddingStart: bars.head,
    scrollPaddingEnd: bars.foot,
    getItemKey: (i) => shown[i]?.key ?? i,
    // the height as drawn: rounded to a pixel, the rows above add up to an offset that leaves a focused row partly under the footer
    measureElement: (el) => el.getBoundingClientRect().height,
  })
  const items = virtual ? virtualizer.getVirtualItems() : []
  const active = Math.min(activeAt, Math.max(0, shown.length - 1))
  const stop = virtual ? tabStopOf(active, items.map((vi) => vi.index)) : active
  const els = useRef(new Map<number, HTMLElement>())
  const pending = useRef<{ index: number; at: number } | null>(null)
  // a key that moved the row asks for focus on it; the row may be drawn only after the list has scrolled to it
  useEffect(() => {
    const want = pending.current
    if (!want) return
    if (Date.now() - want.at > 1000) { pending.current = null; return }
    const el = els.current.get(want.index)
    if (!el) return
    pending.current = null
    const now = document.activeElement
    if (!now || now === document.body || scrollRef.current?.contains(now)) el.focus()
  })
  const onKey = (e: KeyboardEvent<HTMLElement>, ri: number) => {
    if (e.target !== e.currentTarget || e.altKey || e.metaKey) return
    if (e.ctrlKey && e.key !== 'Home' && e.key !== 'End') return
    const range = virtual ? virtualizer.range : null
    const fit = Math.floor((scrollRef.current?.clientHeight ?? 0) / rowHeight)
    const step = range ? pageStepOf(range.startIndex, range.endIndex) : fit > 1 ? fit - 1 : 10
    const to = nextRowOf(e.key, ri, shown.length, step)
    if (to === null) return
    e.preventDefault()
    setActiveAt(to)
    pending.current = { index: to, at: Date.now() }
    if (virtual) virtualizer.scrollToIndex(to)
  }
  const navOf = (ri: number): RowNav => {
    const rowIndex = virtual ? ariaRowIndexAt(ri, hasHeader, openRows) : undefined
    return {
      rowProps: {
        ref: (el) => { if (el) els.current.set(ri, el); else els.current.delete(ri) },
        tabIndex: ri === stop ? 0 : -1,
        'data-row-index': ri,
        'aria-rowindex': rowIndex,
        onFocus: (e) => { if (e.target === e.currentTarget) { setActiveAt(ri); if (pending.current && pending.current.index !== ri) pending.current = null } },
        onKeyDown: (e) => onKey(e, ri),
      },
      nestedIndex: rowIndex === undefined ? undefined : rowIndex + 1,
    }
  }
  if (!virtual) return <tbody className="text-fg-neutral">{shown.map((r, ri) => <Fragment key={r.key}>{draw(r, ri, navOf(ri))}</Fragment>)}</tbody>
  const before = Math.max(0, (items[0]?.start ?? 0) - bars.head)
  const after = Math.max(0, virtualizer.getTotalSize() - ((items[items.length - 1]?.end ?? 0) - bars.head))
  return (
    <>
      {before > 0 && <tbody aria-hidden data-testid="table-rows-before"><tr style={{ height: before }}><td colSpan={spanCount} className="p-0" /></tr></tbody>}
      {items.map((vi) => {
        const r = shown[vi.index]
        return r ? <tbody key={r.key} ref={virtualizer.measureElement} data-index={vi.index} className="text-fg-neutral">{draw(r, vi.index, navOf(vi.index))}</tbody> : null
      })}
      {after > 0 && <tbody aria-hidden data-testid="table-rows-after"><tr style={{ height: after }}><td colSpan={spanCount} className="p-0" /></tr></tbody>}
    </>
  )
}
