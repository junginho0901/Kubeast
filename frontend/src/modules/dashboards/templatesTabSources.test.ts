import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Templates tab with the install's sources told: an install with no metrics store gets one line, no card and no
// read of metric names; one variant of a group is shown (the one the cluster has); a card an address names is marked.

const state = vi.hoisted(() => ({
  prometheus: 'on' as 'on' | 'off',
  names: [] as string[],
  labels: vi.fn(),
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ permissions_matrix: { '*': ['resource.dashboard.read', 'resource.dashboard.write'] } }) } }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: state.prometheus } }) }))
vi.mock('./api', () => ({
  queryApi: { labels: state.labels },
  dashboardsApi: {},
  readList: async () => ({ items: [], total: 0, more: false }),
}))
vi.mock('./templates', async (importActual) => {
  const actual = await importActual<typeof import('./templates')>()
  const tpl = (id: string, variant: string | undefined, requires: string[]) => ({ id, title: id, description: '', tags: [], variant, requires, panels: 1, dashboard: {} })
  return {
    ...actual,
    templatesApi: { list: async () => ({ items: [tpl('tempo', 'svc', ['t1']), tpl('otel', 'svc', ['o1']), tpl('nodes', undefined, ['n1'])], tag_prefix: 'template:' }) },
  }
})

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from './renderTest'
import TemplatesTab from './TemplatesTab'

let mounted: Mounted | null = null
beforeEach(() => {
  state.prometheus = 'on'
  state.labels.mockReset()
  state.labels.mockImplementation(async () => ({ available: true, values: state.names }))
})
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const draw = async (search = '') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [`/dashboards${search}`] }, createElement(TemplatesTab))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}
const cards = (m: Mounted) => m.findAll((n) => n.attributes['data-testid'] === 'template-card').map((n) => n.attributes['data-template'])

describe('the Templates tab and the install sources', () => {
  it('says one line and reads no metric names when the install has no metrics store', async () => {
    state.prometheus = 'off'
    const m = await draw()
    expect(m.find('templates-no-prometheus')).not.toBeNull()
    expect(cards(m)).toEqual([])
    expect(state.labels).not.toHaveBeenCalled()
  })

  it('reads the names once and shows every card where a metrics store is on', async () => {
    state.names = ['t1', 'n1']
    const m = await draw()
    expect(state.labels).toHaveBeenCalledTimes(1)
    expect(m.find('templates-no-prometheus')).toBeNull()
    expect(cards(m)).toEqual(['tempo', 'nodes'])
  })

  it('shows the variant whose metrics the cluster has, both when neither has them, and marks the card an address names', async () => {
    state.names = ['o1']
    expect(cards(await draw('?template=otel'))).toEqual(['otel', 'nodes'])
    expect(mounted!.findAll((n) => n.attributes['aria-current'] === 'true').map((n) => n.attributes['data-template'])).toEqual(['otel'])
    await mounted?.unmount()
    state.names = []
    expect(cards(await draw())).toEqual(['tempo', 'otel', 'nodes'])
  })
})
