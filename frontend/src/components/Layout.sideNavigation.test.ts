import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetNarrowQueryForTests, SIDEBAR_CHOICE_KEY } from '@/utils/narrowSidebar'
import SidebarShell from '@/components/SidebarShell'
import Layout from '@/components/Layout'
import ConfirmProvider from '@/components/ConfirmProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import SideNavigation, { type SideNavigationGroup } from './ui/SideNavigation'

// The three shapes of the sidebar, the person's choice being kept, the keyboard of the icon rail and the menu of a
// person who may not open every entry.

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

const seen = { width: 1440, stored: new Map<string, string>(), keys: [] as Array<(e: unknown) => void> }
let m: Mounted | null = null

beforeEach(() => {
  seen.width = 1440
  seen.stored.clear()
  seen.keys = []
  ;(window as unknown as Record<string, unknown>).matchMedia = (q: string) => ({
    get matches() { return seen.width < Number(/([\d.]+)px/.exec(q)![1]) },
    addEventListener() {},
    removeEventListener() {},
  })
  ;(window as unknown as Record<string, unknown>).localStorage = {
    getItem: (k: string) => seen.stored.get(k) ?? null,
    setItem: (k: string, v: string) => { seen.stored.set(k, v) },
    removeItem: (k: string) => { seen.stored.delete(k) },
  }
  forgetNarrowQueryForTests()
  const doc = document as unknown as Record<string, unknown>
  doc.addEventListener = (type: string, fn: (e: unknown) => void) => { if (type === 'keydown') seen.keys.push(fn) }
  doc.removeEventListener = (type: string, fn: (e: unknown) => void) => { if (type === 'keydown') seen.keys = seen.keys.filter((f) => f !== fn) }
})

afterEach(async () => {
  await m?.unmount()
  m = null
})

const item = (name: string, current = false) => ({ href: `/${name}`, name, current, testId: `nav-${name}` })
const groups: SideNavigationGroup[] = [
  { id: 'core', label: 'Core', items: [item('overview')] },
  { id: 'workloads', label: 'Workloads', items: [item('pods', true), item('deployments')] },
]

const tree = (): ReactNode =>
  createElement(MemoryRouter, null,
    createElement(SidebarShell, {
      kiosk: false,
      place: '/pods',
      sidebar: createElement(SideNavigation, { brand: null, title: 'Kubeast', tagline: '', groups, openGroups: { workloads: true }, onToggleGroup: () => {} }),
      children: createElement('main', { 'data-testid': 'the-page' }),
    }))

const draw = async (width: number) => {
  seen.width = width
  m = await mount(tree() as never)
}

const act = async (fn: () => void) => {
  const { act: reactAct } = await import('react')
  await reactAct(async () => { fn() })
}
const panelClass = () => String(m!.props(m!.findAll((n) => n.attributes?.id === 'app-sidebar')[0]).className)
const button = (group: string) => m!.findAll((n) => n.attributes?.['data-group'] === group)[0]
const flyout = () => m!.find('sidebar-flyout')
const hrefs = (root: FakeNode) => {
  const out: FakeNode[] = []
  const walk = (n: FakeNode) => { if (n.nodeName === 'A') out.push(n); n.childNodes.forEach(walk) }
  walk(root)
  return out
}
// the parts of a browser the rail's keys use
function wire() {
  const nav = m!.find('sidebar-nav')!
  nav.querySelector = (s: string) => button(/data-group="([^"]+)"/.exec(s)![1]) ?? null
  for (const g of groups) button(g.id).focus = vi.fn()
}
const key = (node: FakeNode, k: string) => act(() => {
  (m!.props(node).onKeyDown as (e: unknown) => void)({ key: k, currentTarget: node, preventDefault() {} })
})

describe('the three shapes', () => {
  it('is the full bar from 1280, an icon rail from 768, and a window under that', async () => {
    await draw(1280)
    expect(panelClass()).toContain('w-[16rem]')
    expect(button('core')).toBeUndefined()
    await m!.unmount()
    forgetNarrowQueryForTests()
    await draw(1279)
    expect(panelClass()).toContain('w-[3.15rem]')
    expect(button('workloads')).toBeDefined()
    await m!.unmount()
    forgetNarrowQueryForTests()
    await draw(767)
    expect(m!.find('sidebar-open')).not.toBeNull()
    expect(m!.find('sidebar-collapse')).toBeNull()
  })

  it('keeps the choice, which wins over the width', async () => {
    await draw(1440)
    await m!.click(m!.find('sidebar-collapse'))
    expect(seen.stored.get(SIDEBAR_CHOICE_KEY)).toBe('collapsed')
    expect(panelClass()).toContain('w-[3.15rem]')
    await m!.unmount()
    await draw(1440)
    expect(panelClass()).toContain('w-[3.15rem]')
    expect(panelClass()).not.toContain('sidenav-moves')
    await m!.click(m!.find('sidebar-collapse'))
    await m!.unmount()
    forgetNarrowQueryForTests()
    await draw(900)
    expect(panelClass()).toContain('w-[16rem]')
  })
})

describe('the full bar', () => {
  it('takes a folded group out of the Tab order and says so on its button', async () => {
    await draw(1440)
    const head = (label: string) => m!.findAll((n) => n.nodeName === 'BUTTON' && n.textContent === label)[0]
    const box = (id: string) => m!.findAll((n) => n.attributes?.id === `sidenav-group-${id}`)[0]
    for (const [label, id, open] of [['Core', 'core', false], ['Workloads', 'workloads', true]] as const) {
      expect(m!.props(head(label))['aria-expanded']).toBe(open)
      expect(m!.props(head(label))['aria-controls']).toBe(`sidenav-group-${id}`)
      expect(m!.props(box(id)).inert).toBe(!open)
    }
  })

  it('shows a long name whole, breaking where its words meet', async () => {
    await draw(1440)
    for (const link of hrefs(m!.find('sidebar-nav')!)) {
      const name = m!.findAll((n) => n.parentNode === link && n.nodeName === 'SPAN')[0]
      expect(m!.props(name).className).toContain('break-words')
      expect(m!.props(name).className).not.toContain('truncate')
      expect(m!.props(link).title).toBe(name.textContent)
    }
  })

  // the list shows 0 to 400, its fades 20 at the top and 40 at the bottom; boxes are given by their place in the
  // content and move as the list scrolls
  const scrolled = () => (m!.find('sidebar-nav')! as unknown as { scrollTop: number }).scrollTop
  const at = (top: number, height = 36) => ({ getBoundingClientRect: () => { const y = top - scrolled(); return { top: y, bottom: y + height, height } } })
  const listWith = (entry: unknown, names: unknown[] = []) => {
    const nav = m!.find('sidebar-nav')! as unknown as Record<string, unknown>
    nav.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 })
    nav.querySelector = () => entry
    nav.querySelectorAll = () => names
    nav.scrollTop = 100
    return nav
  }
  const reshape = async () => {
    await m!.click(m!.find('sidebar-collapse'))
    await m!.click(m!.find('sidebar-collapse'))
  }

  it.each([
    ['stays at its top when the chosen entry is clear there', 200, [], 0],
    ['scrolls a first entry of a group out of the lower fade', 380, [], 56],
    ['scrolls to a last entry past the lower edge', 500, [], 176],
    ['lets a name of another group lie in the upper fade', 500, [170], 176],
    ['is not pushed on by names closer together than the fade', 500, [170, 214, 258], 176],
  ])('%s', async (_, top, names, scrollTop) => {
    await draw(1440)
    const nav = listWith(at(top), names.map((y) => at(y, 30)))
    await reshape()
    expect(nav.scrollTop).toBe(scrollTop)
  })

  it('keeps the name of the chosen entry\'s group clear of the upper fade where both fit', async () => {
    await draw(1440)
    // the group's name, six entries and then the chosen one, under another group's name
    const own = 236
    const nav = listWith(at(own + 30 + 6 * 36), [at(200, 30), at(own, 30)])
    await reshape()
    expect(nav.scrollTop).toBe(own + 30 + 7 * 36 - 360)
    expect(own - (nav.scrollTop as number)).toBeGreaterThanOrEqual(20)
  })

  it('brings out an entry the person left in the upper fade', async () => {
    await draw(1440)
    const nav = listWith(at(104))
    await act(() => { (m!.props(m!.find('sidebar-nav')!).onWheel as () => void)() })
    await reshape()
    expect(nav.scrollTop).toBe(0)
  })

  it('leaves an entry that needs a scroll where the person moved the list away from it', async () => {
    await draw(1440)
    const nav = listWith(at(500))
    await act(() => { (m!.props(m!.find('sidebar-nav')!).onWheel as () => void)() })
    await act(() => { (m!.props(m!.find('sidebar-nav')!).onScroll as (e: unknown) => void)({ currentTarget: { scrollTop: 100 } }) })
    expect(nav.scrollTop).toBe(100)
  })

  it('lets the list be once the focus comes into it, and follows again when its shape changes', async () => {
    await draw(1440)
    const nav = listWith(at(500))
    const list = () => m!.props(m!.find('sidebar-nav')!)
    await act(() => { (list().onFocus as () => void)() })
    await act(() => { (list().onScroll as (e: unknown) => void)({ currentTarget: { scrollTop: 5 } }) })
    expect(nav.scrollTop).toBe(100)
    await reshape()
    expect(nav.scrollTop).toBe(176)
  })

  it('leaves a clear entry where the person put the list', async () => {
    await draw(1440)
    const nav = listWith(at(200))
    await act(() => { (m!.props(m!.find('sidebar-nav')!).onWheel as () => void)() })
    await reshape()
    expect(nav.scrollTop).toBe(100)
  })
})

describe('the icon rail', () => {
  it('keeps every link in the document and marks the group of the page', async () => {
    await draw(1000)
    expect(hrefs(m!.find('sidebar-nav')!)).toHaveLength(3)
    expect(m!.props(button('workloads'))['aria-current']).toBe('true')
    expect(m!.props(button('core'))['aria-current']).toBeUndefined()
    expect(button('core').textContent).toBe('Core')
    expect(flyout()).toBeNull()
  })

  it('opens a group beside the bar with ArrowRight and gives the focus back on Escape', async () => {
    await draw(1000)
    wire()
    await key(button('workloads'), 'ArrowRight')
    expect(m!.props(button('workloads'))['aria-expanded']).toBe(true)
    expect(hrefs(flyout()!)).toHaveLength(2)
    const inside = flyout()!
    ;(document as unknown as Record<string, unknown>).activeElement = hrefs(inside)[0]
    await act(() => { seen.keys.forEach((fn) => fn({ key: 'Escape', stopPropagation() {} })) })
    expect(flyout()).toBeNull()
    expect(button('workloads').focus).toHaveBeenCalledTimes(1)
    ;(document as unknown as Record<string, unknown>).activeElement = null
  })

  it('moves between the groups and the links with the arrows, and ArrowLeft goes back', async () => {
    await draw(1000)
    wire()
    await key(button('core'), 'ArrowDown')
    expect(button('workloads').focus).toHaveBeenCalledTimes(1)
    await key(button('workloads'), 'ArrowRight')
    const list = hrefs(flyout()!)
    flyout()!.querySelectorAll = () => list as never
    for (const a of list) a.focus = vi.fn()
    ;(document as unknown as Record<string, unknown>).activeElement = list[0]
    await key(flyout()!, 'ArrowDown')
    expect(list[1].focus).toHaveBeenCalledTimes(1)
    await key(flyout()!, 'ArrowUp')
    expect(list[1].focus).toHaveBeenCalledTimes(2)
    await key(flyout()!, 'ArrowLeft')
    expect(flyout()).toBeNull()
    expect(button('workloads').focus).toHaveBeenCalledTimes(1 + 1)
    ;(document as unknown as Record<string, unknown>).activeElement = null
  })

  it('a press opens and a second press closes', async () => {
    await draw(1000)
    const press = () => act(() => { (m!.props(button('core')).onClick as (e: unknown) => void)({ currentTarget: button('core'), detail: 1 }) })
    await press()
    expect(flyout()).not.toBeNull()
    await press()
    expect(flyout()).toBeNull()
  })
})

describe('pending requests', () => {
  it('puts a dot on the menu button of a narrow window, with words', async () => {
    seen.width = 700
    m = await mount(createElement(SidebarShell, { kiosk: false, place: '/', sidebar: null, pending: 2, children: null }) as never)
    expect(m.find('sidebar-open-dot')!.textContent).toBe('ui.sideNav.pending')
    expect(m.props(m.find('sidebar-open'))['aria-describedby']).toBe('top-nav-pending')
    await m.render(createElement(SidebarShell, { kiosk: false, place: '/', sidebar: null, pending: 0, children: null }) as never)
    expect(m.find('sidebar-open-dot')).toBeNull()
  })
})

describe('the menu of a person who may not open every entry', () => {
  const menuOf = (permissions: string[]) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['me'], { id: 'u1', name: 'u1', role: { id: 2, name: 'Member', permissions: [] }, created_at: '', updated_at: '', permissions_matrix: { self: permissions } })
    qc.setQueryData(['clusters-accessible'], [{ id: 'self', display_name: 'self' }])
    return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/?cluster=self'] },
      createElement(QueryClientProvider, { client: qc },
        createElement(PageContextProvider, null, createElement(ConfirmProvider, null,
          createElement(ClusterProvider, null, createElement(Layout)))))))
  }

  it('lists what the keys open and no admin entry', () => {
    const html = menuOf(['menu.workloads', 'resource.objects.read'])
    expect(html).toContain('href="/workloads/pods"')
    expect(html).not.toContain('href="/admin/')
    expect(menuOf(['resource.objects.read'])).not.toContain('href="/workloads/pods"')
  })
})

describe('the Data sources line of an administrator', () => {
  const drawn = async (alerting: { mode: 'b' | 'c' } | undefined) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['me'], { id: 'u1', name: 'u1', role: { id: 2, name: 'Member', permissions: [] }, created_at: '', updated_at: '', permissions_matrix: { '*': ['admin.clusters.list'] } })
    qc.setQueryData(['clusters-accessible'], [{ id: 'self', display_name: 'self' }])
    qc.setQueryData(['cluster-features', 'self'], { prometheus: { enabled: true }, modules: { enabled: ['console'] }, ...(alerting ? { alerting } : {}) })
    m = await mount(createElement(MemoryRouter, { initialEntries: ['/admin/clusters?cluster=self'] },
      createElement(QueryClientProvider, { client: qc },
        createElement(PageContextProvider, null, createElement(ConfirmProvider, null,
          createElement(ClusterProvider, null, createElement(Layout)))))))
    await m.settle()
    return m.findAll((n) => n.attributes?.['data-testid'] === 'nav-data-sources').map((n) => n.attributes.href)
  }

  it('is in the Admin group with alerting.mode b, and not there with the dashboards module off otherwise', async () => {
    expect(await drawn({ mode: 'b' })).toEqual(['/admin/data-sources'])
    await m!.unmount()
    expect(await drawn(undefined)).toEqual([])
  })
})

// The same conditions as what /alerts has to show. The Go to window lists the menu's lines, so it follows them.
describe('the Alerts line', () => {
  const lines = (over: { mode?: 'a' | 'b' | 'c'; store?: boolean; investigation?: boolean; ai?: boolean; permissions?: string[]; namespaces?: string[]; dashboards?: boolean }) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const permissions = over.permissions ?? ['menu.dashboard', 'resource.pod.read']
    qc.setQueryData(['me'], { id: 'u1', name: 'u1', role: { id: 2, name: 'Member', permissions: [] }, created_at: '', updated_at: '', permissions_matrix: { self: permissions.filter((p) => !p.startsWith('admin.')), '*': permissions.filter((p) => p.startsWith('admin.')) }, ...(over.namespaces ? { cluster_namespaces: { self: over.namespaces } } : {}) })
    qc.setQueryData(['clusters-accessible'], [{ id: 'self', display_name: 'self' }])
    qc.setQueryData(['cluster-features', 'self'], {
      prometheus: { enabled: false }, modules: { enabled: over.dashboards ? ['console', 'dashboards'] : ['console'] },
      ai: { enabled: over.ai ?? true }, alertInvestigation: { enabled: over.investigation ?? false },
      alertStore: { enabled: over.store ?? false, clusters: ['self'] },
      ...(over.mode ? { alerting: { mode: over.mode } } : {}),
    })
    return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/?cluster=self'] },
      createElement(QueryClientProvider, { client: qc },
        createElement(PageContextProvider, null, createElement(ConfirmProvider, null,
          createElement(ClusterProvider, null, createElement(Layout))))))).includes('href="/alerts"')
  }

  it('is there with alerting.mode b or c, the alert store or AI alert investigation, and with none of them is not', () => {
    for (const mode of [undefined, 'a', 'b', 'c'] as const)
      for (const store of [false, true])
        for (const investigation of [false, true])
          for (const ai of [false, true])
            expect([mode, store, investigation, ai, lines({ mode, store, investigation, ai })]).toEqual([mode, store, investigation, ai, mode === 'b' || mode === 'c' || store || (investigation && ai)])
  })

  it('is there for a person whose one tab is the module\'s Rules or the engine\'s contact points', () => {
    expect(lines({ dashboards: true })).toBe(true)
    expect(lines({ dashboards: true, permissions: ['menu.dashboard'] })).toBe(true)
    expect(lines({ mode: 'c', permissions: ['menu.dashboard', 'admin.alerting.manage'] })).toBe(true)
    expect(lines({ dashboards: true, namespaces: ['mon'] })).toBe(false)
    // the Rules tab of mode b reads the cluster's pods
    expect(lines({ mode: 'b', dashboards: true, permissions: ['menu.dashboard'] })).toBe(false)
  })

  it('is not there for a person the screen has nothing for', () => {
    for (const mode of ['b', 'c'] as const) {
      const all = { mode, store: true, investigation: true }
      expect(lines(all)).toBe(true)
      expect(lines({ ...all, permissions: ['menu.dashboard'] })).toBe(false)
      expect(lines({ ...all, namespaces: ['mon'] })).toBe(false)
    }
  })
})
