import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { createElement, useEffect, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetNarrowQueryForTests, menuWindowOpen } from '@/utils/narrowSidebar'
import layoutSrc from './Layout.tsx?raw'
import chatSrc from './FloatingAIChat/index.tsx?raw'
import SidebarShell from './SidebarShell'

// The sidebar's shell in react-dom with a few DOM parts: at 1280 px and up the full bar and the page's left padding, from
// 768 the icon rail; under that the whole width for the page, a bar with the button that opens the menu (aria-expanded,
// aria-controls, a name), and the menu as a window over the page — a dim layer, a close button, Escape (a list inside
// it takes its own Escape first), a link, the focus into it and back to the button, the page inert behind it, another
// address or a cluster picked closing it — which the window going wide lets go. The page is one tree at every width and
// in a kiosk: what is drawn in it is not drawn again when the width crosses 768 px or the kiosk is turned on and off.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

type Listener = { fn: (e: unknown) => void; capture: boolean }

const seen = vi.hoisted(() => ({
  width: 1280,
  changes: new Set<() => void>(),
  keys: [] as Array<{ fn: (e: unknown) => void; capture: boolean }>,
  inside: { focus: vi.fn() },
  tabbed: 0,
  lengths: {} as Record<string, string>,
  mounted: 0,
  unmounted: 0,
  sideMounted: 0,
  sideUnmounted: 0,
}))

vi.mock('@/utils/focusables', () => ({
  firstFocus: () => seen.inside,
  keepTabIn: () => { seen.tabbed++ },
}))

let m: Mounted | null = null

function setWidth(width: number) {
  seen.width = width
  for (const fn of seen.changes) fn()
}

beforeEach(() => {
  seen.width = 1280
  seen.changes.clear()
  seen.keys = []
  seen.inside.focus = vi.fn()
  seen.tabbed = 0
  seen.lengths = {}
  seen.mounted = seen.unmounted = seen.sideMounted = seen.sideUnmounted = 0
  ;(window as unknown as Record<string, unknown>).matchMedia = (q: string) => ({
    get matches() { return seen.width < Number(/([\d.]+)px/.exec(q)?.[1]) },
    addEventListener: (_t: string, fn: () => void) => { seen.changes.add(fn) },
    removeEventListener: (_t: string, fn: () => void) => { seen.changes.delete(fn) },
  })
  // the shell keeps the list it first asked for: each test gives its own and has it read
  forgetNarrowQueryForTests()
  const doc = document as unknown as Record<string, unknown>
  doc.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => { if (type === 'keydown') seen.keys.push({ fn, capture: capture === true }) }
  doc.removeEventListener = (type: string, fn: (e: unknown) => void) => { if (type === 'keydown') seen.keys = seen.keys.filter((l) => l.fn !== fn) }
  doc.documentElement = { style: {
    setProperty: (k: string, v: string) => { seen.lengths[k] = v },
    removeProperty: (k: string) => { delete seen.lengths[k] },
  } }
})

afterEach(async () => {
  await m?.unmount()
  m = null
})

function Probe() {
  useEffect(() => {
    seen.mounted++
    return () => { seen.unmounted++ }
  }, [])
  return createElement('main', { 'data-testid': 'the-page' }, 'page')
}

function SideProbe() {
  useEffect(() => {
    seen.sideMounted++
    return () => { seen.sideUnmounted++ }
  }, [])
  return createElement('nav', { 'data-testid': 'the-nav' }, 'nav')
}

const shell = (kiosk = false, place = '/pods'): ReactNode =>
  createElement(SidebarShell, { kiosk, place, sidebar: createElement(SideProbe), children: createElement(Probe) })

const draw = async (kiosk = false, place = '/pods') => {
  m = await mount(shell(kiosk, place) as never)
  return m
}

// the browser's order for a key: the capture listeners, then the bubble ones unless one stopped it
function press(e: Record<string, unknown>): { stopped: boolean } {
  let stopped = false
  const event = { isComposing: false, shiftKey: false, defaultPrevented: false, preventDefault: vi.fn(), ...e, stopPropagation: () => { stopped = true } }
  const run = (ls: Listener[]) => ls.forEach((l) => l.fn(event))
  run(seen.keys.filter((l) => l.capture))
  if (!stopped) run(seen.keys.filter((l) => !l.capture))
  return { stopped }
}

const classes = (n: FakeNode | null) => String((m!.props(n).className as string | undefined) ?? '')
const prop = (testId: string, name: string) => m!.props(m!.find(testId))[name]

async function act(fn: () => void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => { fn() })
}

async function openMenu(button?: FakeNode | null) {
  const b = button ?? m!.find('sidebar-open')
  await m!.click(b)
}

describe('the sidebar shell', () => {
  it('at 1280 px and up is the fixed bar with the page padded beside it, and has no button', async () => {
    await draw()
    expect(m!.find('sidebar-open')).toBeNull()
    expect(m!.find('narrow-bar')).toBeNull()
    expect(classes(m!.find('the-nav')!.parentNode)).toBe('sidenav-panel fixed inset-y-0 left-0 bg-bg-layer-default border-r border-stroke-neutral-muted w-[16rem]')
    expect(classes(m!.find('the-page')!.parentNode)).toBe('pl-[16rem]')
    expect(m!.find('sidebar-close')).toBeNull()
  })

  it('at 767 px the page has the whole width, with the button on a bar; at 768 it is the rail', async () => {
    seen.width = 767
    await draw()
    expect(m!.find('sidebar-open')).not.toBeNull()
    expect(m!.findAll((n) => classes(n).split(' ').some((c) => c.startsWith('pl-')))).toEqual([])
    await act(() => setWidth(768))
    expect(m!.find('sidebar-open')).toBeNull()
    expect(classes(m!.find('the-page')!.parentNode)).toBe('pl-[3.15rem]')
    await act(() => setWidth(420))
    expect(m!.find('sidebar-open')).not.toBeNull()
  })

  it('names the button and ties it to the menu, closed to begin with', async () => {
    seen.width = 420
    await draw()
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
    expect(prop('sidebar-open', 'aria-controls')).toBe('app-sidebar')
    expect(prop('sidebar-open', 'aria-label')).toBe('layout.openMenu')
    expect(prop('sidebar-panel', 'id')).toBe('app-sidebar')
    expect(prop('sidebar-panel', 'hidden')).toBe(true)
    expect(prop('sidebar-panel', 'role')).toBeUndefined()
    expect(m!.find('sidebar-scrim')).toBeNull()
  })

  it('opens as a window over the page: expanded, a dialog named, a dim layer, the page inert, the focus inside, the flag set', async () => {
    seen.width = 700
    await draw()
    await openMenu()
    expect(prop('sidebar-open', 'aria-expanded')).toBe(true)
    expect([prop('sidebar-panel', 'hidden'), prop('sidebar-panel', 'role'), prop('sidebar-panel', 'aria-modal'), prop('sidebar-panel', 'aria-label')]).toEqual([undefined, 'dialog', 'true', 'layout.menuWindow'])
    expect(m!.find('sidebar-scrim')).not.toBeNull()
    expect(prop('narrow-page', 'inert')).toBe(true)
    expect(seen.inside.focus).toHaveBeenCalledTimes(1)
    expect(menuWindowOpen()).toBe(true)
  })

  it('gives the narrow window a visible close button, named, which closes it and gives the focus back to the open button', async () => {
    seen.width = 700
    await draw()
    const button = m!.find('sidebar-open')!
    button.focus = vi.fn()
    button.isConnected = true
    await openMenu(button)
    expect(prop('sidebar-close', 'aria-label')).toBe('layout.closeMenu')
    await m!.click(m!.find('sidebar-close'))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
    expect(button.focus).toHaveBeenCalledTimes(1)
    expect(menuWindowOpen()).toBe(false)
  })

  it('closes on a press of the dim layer and gives the focus back to the button', async () => {
    seen.width = 700
    await draw()
    const button = m!.find('sidebar-open')!
    button.focus = vi.fn()
    button.isConnected = true
    await openMenu(button)
    await m!.click(m!.find('sidebar-scrim'))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
    expect(m!.find('sidebar-scrim')).toBeNull()
    expect(prop('narrow-page', 'inert')).toBeUndefined()
    expect(button.focus).toHaveBeenCalledTimes(1)
  })

  it('closes on Escape, which goes no further, and gives the focus back', async () => {
    seen.width = 700
    await draw()
    const button = m!.find('sidebar-open')!
    button.focus = vi.fn()
    button.isConnected = true
    await openMenu(button)
    expect(seen.keys.length).toBe(1)
    expect(seen.keys[0].capture).toBe(false)
    const e = { key: 'Escape', preventDefault: vi.fn() }
    await act(() => { press(e) })
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
    expect(button.focus).toHaveBeenCalledTimes(1)
    expect(seen.keys.length).toBe(0)
  })

  it('an Escape that closes a list inside the menu leaves the menu open, and the next one closes it', async () => {
    seen.width = 700
    await draw()
    await openMenu()
    // the cluster picker's list: heard first, in capture, and goes no further
    const list: Listener = { capture: true, fn: (e) => { (e as { stopPropagation(): void }).stopPropagation() } }
    seen.keys.unshift(list)
    await act(() => { press({ key: 'Escape' }) })
    expect(prop('sidebar-open', 'aria-expanded')).toBe(true)
    seen.keys = seen.keys.filter((l) => l !== list)
    await act(() => { press({ key: 'Escape' }) })
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
  })

  it('keeps Tab inside the open menu', async () => {
    seen.width = 700
    await draw()
    await openMenu()
    await act(() => { press({ key: 'Tab' }) })
    expect(seen.tabbed).toBe(1)
  })

  it('closes when a plain press lands on a link or a cluster in the menu, not on another press and not on one that opens a new tab', async () => {
    seen.width = 700
    await draw()
    await openMenu()
    const onClick = m!.props(m!.find('sidebar-panel')).onClick as (e: unknown) => void
    const link = { closest: (s: string) => (s.includes('a[href]') ? {} : null) }
    await act(() => onClick({ target: { closest: () => null } }))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(true)
    await act(() => onClick({ target: link, ctrlKey: true, button: 0 }))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(true)
    await act(() => onClick({ target: link, button: 0 }))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
  })

  it('closes when the address changes (back, forward, a navigate), and a cluster picked in it closes it too', async () => {
    seen.width = 700
    await draw(false, '/pods')
    await openMenu()
    await m!.render(shell(false, '/nodes') as never)
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
    await openMenu()
    expect(prop('sidebar-open', 'aria-expanded')).toBe(true)
    await m!.render(shell(false, '/nodes') as never)
    expect(prop('sidebar-open', 'aria-expanded')).toBe(true)
    const onClick = m!.props(m!.find('sidebar-panel')).onClick as (e: unknown) => void
    await act(() => onClick({ target: { closest: (s: string) => (s.includes('cluster-option-') ? {} : null) }, button: 0 }))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
  })

  it('lets the window go when it is widened, and is not open when it narrows again', async () => {
    seen.width = 700
    await draw()
    await openMenu()
    await act(() => setWidth(1280))
    expect(m!.find('sidebar-scrim')).toBeNull()
    expect(m!.find('sidebar-panel')).toBeNull()
    expect(classes(m!.find('the-nav')!.parentNode)).toContain('w-[16rem]')
    expect(menuWindowOpen()).toBe(false)
    await act(() => setWidth(700))
    expect(prop('sidebar-open', 'aria-expanded')).toBe(false)
    expect(prop('sidebar-panel', 'hidden')).toBe(true)
  })

  it('draws a kiosk with no bar, no button and no padding at any width', async () => {
    seen.width = 700
    await draw(true)
    expect([m!.find('sidebar-open'), m!.find('the-nav'), m!.find('sidebar-panel')]).toEqual([null, null, null])
    expect(classes(m!.find('the-page')!.parentNode)).toBe('')
    await act(() => setWidth(1280))
    expect(classes(m!.find('the-page')!.parentNode)).toBe('')
    expect(m!.find('the-nav')).toBeNull()
  })

  it('sets the bar and sidebar lengths the page reads, and takes them off when it goes', async () => {
    seen.width = 700
    await draw()
    expect(seen.lengths).toEqual({ '--app-bar-h': '3.5rem', '--app-sidebar-w': '0px' })
    await act(() => setWidth(1280))
    expect(seen.lengths).toEqual({ '--app-bar-h': '0px', '--app-sidebar-w': '16rem' })
    await act(() => setWidth(1000))
    expect(seen.lengths).toEqual({ '--app-bar-h': '0px', '--app-sidebar-w': '3.15rem' })
    await act(() => setWidth(1280))
    await m!.render(shell(true) as never)
    expect(seen.lengths).toEqual({ '--app-bar-h': '0px', '--app-sidebar-w': '0px' })
    await m!.unmount()
    expect(seen.lengths).toEqual({})
    m = null
  })
})

describe('what is drawn in the page across widths and a kiosk', () => {
  it('is mounted once while the window crosses 768 px both ways', async () => {
    seen.width = 1280
    await draw()
    expect([seen.mounted, seen.unmounted]).toEqual([1, 0])
    await act(() => setWidth(767))
    await act(() => setWidth(768))
    await act(() => setWidth(420))
    await act(() => setWidth(1280))
    expect([seen.mounted, seen.unmounted]).toEqual([1, 0])
    // the sidebar's own content keeps its state too
    expect([seen.sideMounted, seen.sideUnmounted]).toEqual([1, 0])
  })

  it('is mounted once while a kiosk is turned on and off, wide and narrow, and while the menu opens and closes', async () => {
    seen.width = 1280
    await draw()
    await m!.render(shell(true) as never)
    await m!.render(shell(false) as never)
    await act(() => setWidth(700))
    await m!.render(shell(true) as never)
    await m!.render(shell(false) as never)
    await openMenu()
    await m!.click(m!.find('sidebar-scrim'))
    expect([seen.mounted, seen.unmounted]).toEqual([1, 0])
  })
})

describe('the layers beside the page and the floating chat while the menu is open', () => {
  it('Layout makes the drawer, the module windows and the chat inert while it is, and the chat takes no shortcut', () => {
    expect(layoutSrc).toMatch(/<div className="contents" inert=\{menuOpen \? true : undefined\}>/)
    expect(layoutSrc).toContain('place={location.pathname + location.search}')
    expect(chatSrc).toContain("useChatShortcut(pageType !== 'ai-chat' && !menuWindowOpen,")
    expect(chatSrc).toContain('const menuWindowOpen = useMenuWindowOpen()')
  })
})
