import { mount, type Mounted } from '@/testing/renderTest'
import { createElement, lazy, Suspense } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { forgetNarrowQueryForTests } from '@/utils/narrowSidebar'
import SidebarShell from '@/components/SidebarShell'
import SideNavigation, { type SideNavigationGroup } from './SideNavigation'

// A line under an entry may be lazy (a module's starred list). While its code is on the way the sidebar stays.

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

const Below = lazy(() => new Promise<{ default: () => null }>(() => {}))
const Broken = lazy(() => Promise.reject<{ default: () => null }>(new Error('Failed to fetch dynamically imported module')))
const groupsOf = (below: typeof Below): SideNavigationGroup[] => [{ id: 'observability', label: 'Observability', items: [{ href: '/dashboards', name: 'Dashboards', current: false, testId: 'nav-dashboards', below }] }]

let m: Mounted | null = null
afterEach(async () => {
  await m?.unmount()
  m = null
})

const draw = async (width: number, below = Below) => {
  ;(window as unknown as Record<string, unknown>).matchMedia = (q: string) => ({
    matches: width < Number(/([\d.]+)px/.exec(q)![1]),
    addEventListener() {},
    removeEventListener() {},
  })
  ;(window as unknown as Record<string, unknown>).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  const doc = document as unknown as Record<string, unknown>
  doc.addEventListener = () => {}
  doc.removeEventListener = () => {}
  forgetNarrowQueryForTests()
  m = await mount(createElement(MemoryRouter, null,
    createElement(Suspense, { fallback: createElement('div', { 'data-testid': 'screen-gone' }) },
      createElement(SidebarShell, {
        kiosk: false,
        place: '/pods',
        sidebar: createElement(SideNavigation, { brand: null, title: 'Kubeast', tagline: '', groups: groupsOf(below), openGroups: { observability: true }, onToggleGroup: () => {} }),
        children: createElement('main', { 'data-testid': 'the-page' }),
      }))) as never)
}

describe('a lazy line under a sidebar entry', () => {
  it('leaves the sidebar and the page on the screen while its code is fetched', async () => {
    await draw(1440)
    expect(m!.find('screen-gone')).toBeNull()
    expect(m!.find('nav-dashboards')).not.toBeNull()
    expect(m!.find('the-page')).not.toBeNull()
  })

  it('does the same in the window beside the icon rail', async () => {
    await draw(1000)
    const rail = m!.findAll((n) => n.attributes?.['data-group'] === 'observability')[0]
    const { act } = await import('react')
    await act(async () => {
      ;(m!.props(rail).onKeyDown as (e: unknown) => void)({ key: 'ArrowRight', currentTarget: rail, preventDefault() {} })
    })
    expect(m!.find('sidebar-flyout')).not.toBeNull()
    expect(m!.find('screen-gone')).toBeNull()
    expect(m!.find('the-page')).not.toBeNull()
  })

  it('says so in its place, and leaves the rest, when its code cannot be read', async () => {
    await draw(1440, Broken)
    await m!.settle()
    expect(m!.find('sidenav-below-failed')).not.toBeNull()
    expect(m!.find('nav-dashboards')).not.toBeNull()
    expect(m!.find('the-page')).not.toBeNull()
  })
})

describe('with reduced motion', () => {
  it('turns the colour transition off on an entry and on a group heading', async () => {
    await draw(1440)
    const heading = m!.findAll((n) => n.attributes?.['aria-controls'] === 'sidenav-group-observability' && n.attributes?.['aria-expanded'] !== undefined)[0]
    for (const node of [m!.find('nav-dashboards')!, heading]) {
      const classes = String(m!.props(node).className).split(' ')
      expect(classes).toContain('transition-colors')
      expect(classes).toContain('motion-reduce:transition-none')
    }
  })
})
