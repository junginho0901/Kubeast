import { describe, expect, it, vi } from 'vitest'

import { layoutLengths, menuKeyDown, menuWindowOpen, NARROW_QUERY, pressClosesMenu, setMenuWindowOpen, showCurrentItem, SIDEBAR_BREAKPOINT_PX } from './narrowSidebar'

// The folded sidebar's rules that need no page: the width it folds at (the query the browser is asked, read at 767,
// 767.99 and 768 px), the keys of the open menu (Escape closes and goes no further; Tab wraps inside it, with the real
// keepTabIn; a key a list already took is left alone), which press closes it (a plain one on a link or a cluster), the
// current entry scrolled to, the lengths the page reads and the flag outside layers read.

function widthLimit(): number {
  const m = /^\(width < ([\d.]+)px\)$/.exec(NARROW_QUERY)
  if (!m) throw new Error(`unexpected query ${NARROW_QUERY}`)
  return Number(m[1])
}

type Fake = { tabIndex: number; focus: () => void; getClientRects: () => number[]; compareDocumentPosition: (o: Fake) => number; order: number }

function fakeMenu(count: number) {
  const list: Fake[] = Array.from({ length: count }, (_, order) => ({
    order,
    tabIndex: 0,
    focus: vi.fn(),
    getClientRects: () => [1],
    // Node.DOCUMENT_POSITION_PRECEDING 2, FOLLOWING 4
    compareDocumentPosition(other: Fake) { return other.order > this.order ? 4 : other.order < this.order ? 2 : 0 },
  }))
  const root = { querySelectorAll: () => list, contains: (n: unknown) => list.includes(n as Fake) }
  return { list, root: root as unknown as HTMLElement }
}

const key = (k: string, extra: Record<string, unknown> = {}) => ({
  key: k, isComposing: false, shiftKey: false, defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra,
})

describe('the width the sidebar folds at', () => {
  it('is narrow at 767 and 767.99 px and wide at 768 px, by the query the browser is asked', () => {
    expect(SIDEBAR_BREAKPOINT_PX).toBe(768)
    const narrow = (w: number) => w < widthLimit()
    expect([420, 700, 767, 767.99, 768, 1280].map(narrow)).toEqual([true, true, true, true, false, false])
  })
})

describe('the keys of the open menu', () => {
  it('Escape closes it and goes no further', () => {
    const close = vi.fn()
    const e = key('Escape')
    menuKeyDown(e as never, null, null, close)
    expect(close).toHaveBeenCalledTimes(1)
    expect(e.stopPropagation).toHaveBeenCalledTimes(1)
  })

  it('an Escape a list inside the menu already took leaves the menu open', () => {
    const close = vi.fn()
    menuKeyDown(key('Escape', { defaultPrevented: true }) as never, null, null, close)
    expect(close).not.toHaveBeenCalled()
  })

  it('Escape of an input method composing does nothing', () => {
    const close = vi.fn()
    menuKeyDown(key('Escape', { isComposing: true }) as never, null, null, close)
    expect(close).not.toHaveBeenCalled()
  })

  it('Tab through every control goes round to the first, Shift+Tab before the first goes to the last, and between them the browser moves it', () => {
    const { list, root } = fakeMenu(3)
    const last = key('Tab')
    menuKeyDown(last as never, root, list[2] as unknown as Element, vi.fn())
    expect([last.preventDefault.mock.calls.length, (list[0].focus as ReturnType<typeof vi.fn>).mock.calls.length]).toEqual([1, 1])

    const first = key('Tab', { shiftKey: true })
    menuKeyDown(first as never, root, list[0] as unknown as Element, vi.fn())
    expect([first.preventDefault.mock.calls.length, (list[2].focus as ReturnType<typeof vi.fn>).mock.calls.length]).toEqual([1, 1])

    const middle = key('Tab')
    menuKeyDown(middle as never, root, list[1] as unknown as Element, vi.fn())
    expect(middle.preventDefault).not.toHaveBeenCalled()
  })

  it('Tab from outside the menu comes into it', () => {
    const { list, root } = fakeMenu(2)
    const e = key('Tab')
    menuKeyDown(e as never, root, { outside: true } as unknown as Element, vi.fn())
    expect([e.preventDefault.mock.calls.length, (list[0].focus as ReturnType<typeof vi.fn>).mock.calls.length]).toEqual([1, 1])
  })

  it('other keys do nothing', () => {
    const close = vi.fn()
    const e = key('a')
    menuKeyDown(e as never, null, null, close)
    expect([close.mock.calls.length, e.preventDefault.mock.calls.length, e.stopPropagation.mock.calls.length]).toEqual([0, 0, 0])
  })
})

describe('what closes the menu', () => {
  const press = (match: string | null, extra: Record<string, unknown> = {}) => ({
    target: { closest: (s: string) => (match && s.includes(match) ? {} : null) },
    ...extra,
  })

  it('a plain press on a link or on a cluster does, a press on a button or text does not', () => {
    expect([
      pressClosesMenu(press('a[href]') as never),
      pressClosesMenu(press('cluster-option-') as never),
      pressClosesMenu(press(null) as never),
      pressClosesMenu({ target: null }),
    ]).toEqual([true, true, false, false])
  })

  it('a press with a modifier key or another mouse button, which opens a new tab or window, does not', () => {
    expect([
      pressClosesMenu(press('a[href]', { metaKey: true }) as never),
      pressClosesMenu(press('a[href]', { ctrlKey: true }) as never),
      pressClosesMenu(press('a[href]', { shiftKey: true }) as never),
      pressClosesMenu(press('a[href]', { altKey: true }) as never),
      pressClosesMenu(press('a[href]', { button: 1 }) as never),
      pressClosesMenu(press('a[href]', { button: 0 }) as never),
    ]).toEqual([false, false, false, false, false, true])
  })
})

describe('the current entry as the menu opens', () => {
  it('is scrolled to, nearest, and nothing breaks without a list or an entry', () => {
    const scrollIntoView = vi.fn()
    const selectors: string[] = []
    showCurrentItem({ querySelector: ((s: string) => { selectors.push(s); return { scrollIntoView } }) as never })
    expect(selectors).toEqual(['[aria-current="page"]'])
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(() => showCurrentItem({ querySelector: (() => null) as never })).not.toThrow()
    expect(() => showCurrentItem(null)).not.toThrow()
    expect(() => showCurrentItem({} as never)).not.toThrow()
  })
})

describe('the lengths the page reads', () => {
  it('are a bar of 3.5rem and no sidebar width when narrow, 16rem or the rail and no bar when wide, none of either in a kiosk', () => {
    expect(layoutLengths(false, false, true)).toEqual({ bar: '0px', sidebar: '3.15rem' })
    expect([layoutLengths(true, false), layoutLengths(false, false), layoutLengths(true, true), layoutLengths(false, true)]).toEqual([
      { bar: '3.5rem', sidebar: '0px' },
      { bar: '0px', sidebar: '16rem' },
      { bar: '0px', sidebar: '0px' },
      { bar: '0px', sidebar: '0px' },
    ])
  })
})

describe('the flag the layers beside the page read', () => {
  it('follows what is set', () => {
    setMenuWindowOpen(true)
    expect(menuWindowOpen()).toBe(true)
    setMenuWindowOpen(false)
    expect(menuWindowOpen()).toBe(false)
  })
})
