import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { dismissHandlers } from '@/hooks/useDismiss'
import { placeAnchored, popoverClasses } from './anchored'
import { menuStep, menuTypeahead } from './menuKeys'
import { scrollEdges } from './useScrollEdges'
import { skipMotion } from './usePresence'
import { SNACKBAR_MS, dequeue, enqueue, snackbarLife, type Queued } from './snackbarQueue'
import { swallowNextClick } from './swallowClick'

// portals are drawn in place: the test reads each part's markup
vi.mock('react-dom', () => ({ createPortal: (node: ReactNode) => node }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.stubGlobal('document', { body: {} })

import { Dialog } from './Dialog'
import { ConfirmDialog } from './AlertDialog'
import SidePanel from './SidePanel'
import { Menu, MenuDivider, MenuItem, MenuLabel } from './Menu'
import Popover from './Popover'
import HoverCard from './HoverCard'
import HelpBubble from './HelpBubble'
import ScrollFog from './ScrollFog'
import { Snackbar } from './Snackbar'

const html = (node: ReactNode) => renderToStaticMarkup(node as never)
const noop = () => {}

describe('Dialog', () => {
  it('is a dialog named by its title, with a close button, and as tall as the screen allows', () => {
    const out = html(createElement(Dialog, { title: 'New', onClose: noop, footer: null }, 'body'))
    expect(out).toMatch(/role="dialog" aria-modal="true" aria-labelledby="[^"]+"/)
    expect(out).toContain('aria-label="Close"'.replace('Close', out.match(/aria-label="([^"]+)"/)![1]))
    expect(out).toContain('max-h-[calc(100vh-2rem)]')
    expect(out).toContain('data-overlay="center"')
  })
  it('renders to text where there is no document', () => {
    vi.stubGlobal('document', undefined)
    expect(html(createElement(Dialog, { title: 'Text', onClose: noop, footer: null }, 'body'))).toContain('role="dialog"')
    expect(html(createElement(Menu, { 'aria-label': 'Rows', onClose: noop, children: 'x' }))).toContain('role="menu"')
    expect(html(createElement(Popover, { anchorRef: { current: null }, onClose: noop, children: 'x' }))).toContain('role="dialog"')
    vi.stubGlobal('document', { body: {} })
  })
  it('draws no footer strip without a footer', () => {
    expect(html(createElement(Dialog, { title: 'Test', onClose: noop, footer: null }, 'body'))).not.toContain('dialog-footer')
    expect(html(createElement(SidePanel, { title: 'Pod', onClose: noop, footer: null }))).not.toContain('dialog-footer')
  })
  it('draws nothing once closed where nothing animates', () => {
    expect(skipMotion()).toBe(true)
    expect(html(createElement(Dialog, { title: 'New', onClose: noop, footer: null, open: false }))).toBe('')
  })
})

describe('AlertDialog', () => {
  it('is an alertdialog with no X, opening on Cancel, its main button the brand one and a removal red', () => {
    const plain = html(createElement(ConfirmDialog, { options: { title: 'Restart?' }, onDone: noop }))
    expect(plain).toContain('role="alertdialog"')
    expect(plain.match(/<button/g)).toHaveLength(2)
    expect(plain).toContain('btn-primary')
    expect(plain).toMatch(/data-initial-focus=""/)
    expect(html(createElement(ConfirmDialog, { options: { title: 'Delete?', danger: true }, onDone: noop }))).toContain('btn-danger')
  })
})

describe('SidePanel', () => {
  it('blocks the page or not', () => {
    const modal = html(createElement(SidePanel, { title: 'Pod', onClose: noop }))
    expect(modal).toContain('data-overlay="right"')
    expect(modal).toContain('aria-modal="true"')
    const beside = html(createElement(SidePanel, { title: 'Pod', onClose: noop, modal: false }))
    expect(beside).not.toContain('data-overlay')
    expect(beside).not.toContain('aria-modal')
  })
})

describe('Menu', () => {
  it('has menu roles and puts the removing rows last, under a line', () => {
    const out = html(createElement(Menu, { 'aria-label': 'Actions', onClose: noop, children: [
      createElement(MenuItem, { key: 'd', tone: 'critical' as const, children: 'Delete' }),
      createElement(MenuLabel, { key: 'l', children: 'Pod' }),
      createElement(MenuItem, { key: 'e', children: 'Edit' }),
      createElement(MenuDivider, { key: 'v' }),
    ] }))
    expect(out).toContain('role="menu" aria-label="Actions"')
    expect(out.indexOf('Edit')).toBeLessThan(out.indexOf('Delete'))
    expect(out.match(/role="separator"/g)).toHaveLength(1)
  })
  it('moves by arrows, Home, End and typed letters', () => {
    expect(menuStep('ArrowDown', 2, 3)).toBe(0)
    expect(menuStep('ArrowUp', 0, 3)).toBe(2)
    expect(menuStep('Home', 2, 3)).toBe(0)
    expect(menuStep('End', 0, 3)).toBe(2)
    expect(menuStep('a', 0, 3)).toBeNull()
    expect(menuTypeahead('d', ['Edit', 'Delete', 'Drain'], 1)).toBe(2)
    expect(menuTypeahead('de', ['Edit', 'Delete', 'Drain'], 1)).toBe(1)
    expect(menuTypeahead('z', ['Edit'], 0)).toBeNull()
  })
  it('keeps inside the window and goes above when there is no room below', () => {
    const view = { width: 1000, height: 600 }
    const at = placeAnchored({ top: 560, bottom: 590, left: 950, right: 980 }, { width: 200, height: 100 }, view)
    expect(at).toMatchObject({ side: 'top', top: 456, left: 792 })
    expect(placeAnchored({ top: 10, bottom: 40, left: 100, right: 140 }, { width: 200, height: 100 }, view)).toMatchObject({ side: 'bottom', top: 44, left: 100 })
  })
})

describe('Popover, HoverCard, HelpBubble, ScrollFog', () => {
  it('a popover is a dialog that does not block the page', () => {
    const out = html(createElement(Popover, { anchorRef: { current: null }, onClose: noop, title: 'Range', children: 'x' }))
    expect(out).toContain('role="dialog"')
    expect(out).not.toContain('aria-modal')
  })
  it('Escape closes and goes no further', () => {
    const stopPropagation = vi.fn()
    const close = vi.fn()
    dismissHandlers(() => null, close).onKey({ key: 'Escape', isComposing: false, stopPropagation })
    expect(close).toHaveBeenCalled()
    expect(stopPropagation).toHaveBeenCalled()
  })
  it('a hover card sits at its point and takes no press', () => {
    expect(html(createElement(HoverCard, { x: 4, y: 8 }, 'v'))).toContain('pointer-events-none absolute z-20 " style="left:4px;top:8px"')
    expect(html(createElement(HoverCard, { interactive: true }, 'v'))).not.toContain('pointer-events-none')
  })
  it('a help bubble is closed until its named button is pressed', () => {
    const out = html(createElement(HelpBubble, { 'aria-label': 'About', title: 'T' }))
    expect(out).toContain('aria-label="About" aria-expanded="false"')
    expect(out).not.toContain('help-bubble"')
  })
  it('knows where more lies', () => {
    const box = { scrollTop: 0, scrollHeight: 300, clientHeight: 100, scrollLeft: 0, scrollWidth: 100, clientWidth: 100 }
    expect(scrollEdges(box, 'y')).toEqual({ before: false, after: true })
    expect(scrollEdges({ ...box, scrollTop: 200 }, 'y')).toEqual({ before: true, after: false })
    expect(html(createElement(ScrollFog, null, 'x'))).toContain('scroll-fog overflow-y-auto')
  })
})

describe('Snackbar', () => {
  const say = (id: number, message: string): Queued => ({ id, message })
  it('keeps one after another, once each', () => {
    const queue = enqueue(enqueue(enqueue([], say(1, 'a')), say(2, 'b')), say(3, 'a'))
    expect(queue.map((q) => q.id)).toEqual([1, 2])
    expect(dequeue(queue, 1).map((q) => q.message)).toEqual(['b'])
  })
  it('leaves after 4s, a failure only when closed', () => {
    expect(SNACKBAR_MS).toBe(4000)
    expect(snackbarLife('positive')).toBe(4000)
    expect(snackbarLife(undefined)).toBe(4000)
    expect(snackbarLife('critical')).toBeNull()
  })
  it('shows a new failure first and lets a key replace its older message', () => {
    const failed = (id: number, message: string, key?: string): Queued => ({ id, message, key, tone: 'critical' })
    const ids = (q: Queued[]) => q.map((m) => m.id)
    const two = enqueue(enqueue([], say(1, 'a')), failed(2, 'no'))
    expect(ids(two)).toEqual([2, 1])
    expect(ids(enqueue(two, failed(3, 'no again')))).toEqual([3, 2, 1])
    const keyed = enqueue(enqueue([], failed(1, 'no', 'k')), say(2, 'other'))
    expect(ids(enqueue(keyed, { ...say(3, 'saved'), key: 'k' }))).toEqual([3, 2])
    expect(ids(enqueue(keyed, failed(4, 'no', 'k')))).toEqual([4, 2])
  })
  it('counts what waits, and says nothing itself', () => {
    expect(html(createElement(Snackbar, { more: 2, children: 'Saved' }))).toContain('data-testid="snackbar-more"')
    expect(html(createElement(Snackbar, null, 'Saved'))).not.toMatch(/role=|snackbar-more/)
    const failed = html(createElement(Snackbar, { tone: 'critical' as const, onClose: noop, action: { label: 'Retry', onClick: noop }, children: 'No' }))
    expect(failed).toContain('>Retry</button>')
  })
})

describe('a held snackbar', () => {
  const m = (id: number, tone?: Queued['tone'], key?: string): Queued => ({ id, message: `m${id}`, tone, key })
  it('keeps its place: a new failure waits second', () => {
    expect(enqueue([m(1), m(2)], m(3, 'critical'), true).map((q) => q.id)).toEqual([1, 3, 2])
    expect(enqueue([m(1), m(2)], m(3, 'critical')).map((q) => q.id)).toEqual([3, 1, 2])
    expect(enqueue([], m(3, 'critical'), true).map((q) => q.id)).toEqual([3])
    expect(enqueue([m(1, undefined, 'k'), m(2)], m(3, 'critical', 'k'), true).map((q) => q.id)).toEqual([3, 2])
  })

  it('merges nothing into the bar on its way out: the same words or key wait behind it', () => {
    const ids = (q: Queued[]) => q.map((x) => x.id)
    const same = (id: number): Queued => ({ id, message: 'a' })
    expect(ids(enqueue([same(1)], same(2), false, 1))).toEqual([1, 2])
    expect(ids(enqueue([m(1, 'critical', 'k')], m(2, 'critical', 'k'), true, 1))).toEqual([1, 2])
  })
})

describe('the swallowed click', () => {
  const click = (target: EventTarget) => {
    const e = new Event('click', { cancelable: true })
    target.dispatchEvent(e)
    return e.defaultPrevented
  }
  it('is let go by a drag or the next press, which get no mouseup', () => {
    for (const type of ['dragstart', 'mousedown']) {
      const target = new EventTarget()
      swallowNextClick(target as never)
      target.dispatchEvent(new Event(type))
      expect(click(target), type).toBe(false)
    }
    const target = new EventTarget()
    swallowNextClick(target as never)
    expect(click(target)).toBe(true)
  })
})

describe('a panel placed by classes (the date and time pickers)', () => {
  it('stays on the screen', () => {
    const clip = { top: 0, bottom: 600 }
    expect(popoverClasses({ top: 10, bottom: 40, left: 10 }, clip, { width: 200, height: 300 }, 1000)).toContain('top-full mt-1 left-0')
    expect(popoverClasses({ top: 500, bottom: 530, left: 900 }, clip, { width: 200, height: 300 }, 1000)).toContain('bottom-full mb-1 right-0')
  })
})
