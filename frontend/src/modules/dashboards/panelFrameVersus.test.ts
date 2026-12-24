import { afterEach, describe, expect, it, vi } from 'vitest'

// "Compare one series with the rest" from the panel's own menu: the entry opens the card, and the card compares what the
// panel draws. The frame runs in react-dom with a few DOM parts (renderTest.ts); the read and the page are replaced.

const state = vi.hoisted(() => ({ read: null as unknown }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => state.read }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', () => ({ PANEL_BODIES: new Proxy({}, { get: () => () => null }) }))
vi.mock('react-dom', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), createPortal: (child: unknown) => child }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (p: { children?: unknown; footer?: unknown }) => [p.children, p.footer] }))
vi.mock('@/components/CustomDropdown', async () => {
  const { createElement: h } = await import('react')
  return { default: (p: { options: Array<{ label: string }> }) => h('div', { 'data-testid': 'versus-pick' }, p.options.map((o) => o.label).join('|')) }
})

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const frameOf = (refId: string, pod: string, v: number) => ({ refId, name: `${refId} ${pod}`, labels: { pod }, times: [60, 120], values: [v, v] })
const panel = {
  kind: 'timeseries', title: 'CPU',
  queries: [
    { refId: 'A', expr: 'used', hide: true },
    { refId: 'B', expr: 'asked', hide: true },
    { refId: 'C', ext: { datasource: { uid: '__expr__' }, type: 'math', expression: '$A / $B' } },
  ],
} as unknown as Panel

describe('one series against the rest, from the panel menu', () => {
  it('opens from the menu and compares the formula\'s series, not the hidden queries it reads', async () => {
    state.read = {
      result: { frames: [frameOf('A', 'x', 1), frameOf('A', 'y', 2), frameOf('B', 'x', 4), frameOf('B', 'y', 4)], moreSeries: 7, logs: [], logsTruncated: false },
      loading: false, refreshing: false, unavailable: false,
    }
    mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
      name: 'p1', panel, title: 'CPU', actions: { analysis: { ask: () => {} } },
      ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
    } as never)))
    await mounted.click(mounted.find('panel-menu'))
    await mounted.click(mounted.find('panel-menu-versus'))
    const listed = mounted.find('versus-pick')?.textContent ?? ''
    expect(listed.split('|')).toHaveLength(2)
    expect(listed).not.toMatch(/(^|\|)[AB] /)
    expect(mounted.find('versus-more')).not.toBeNull()
  })
})
