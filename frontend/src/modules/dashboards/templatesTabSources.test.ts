import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Templates tab with the install's sources told: an install with no metrics store gets one line, no card and no
// read of metric names; one variant of a group is shown (the one the cluster has); a card an address names is marked.

const state = vi.hoisted(() => ({
  prometheus: 'on' as 'on' | 'off',
  names: [] as string[],
  labels: vi.fn(),
  made: [] as string[],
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
  readList: async () => ({ items: state.made.map((id) => ({ id, name: id, title: id, tags: [`template:${id}`] })), total: 0, more: false }),
}))
vi.mock('./writes', () => ({ saveDashboard: async () => { state.made.push('tempo'); return { kind: 'saved', envelope: { dashboard: { metadata: { id: 'new' } } } } } }))
vi.mock('./templates', async (importActual) => {
  const actual = await importActual<typeof import('./templates')>()
  const tpl = (id: string, variant: string | undefined, requires: string[], optional?: string[]) => ({ id, title: id, description: '', tags: [], variant, requires, optional, panels: 1, dashboard: { metadata: { name: id } } })
  return {
    ...actual,
    templatesApi: { list: async () => ({ items: [tpl('tempo', 'svc', ['t1']), tpl('otel', 'svc', ['o1']), tpl('nodes', undefined, ['n1'], ['n2'])], tag_prefix: 'template:' }) },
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
  state.made = []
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
    expect(state.labels.mock.calls[0].slice(0, 2)).toEqual(['c1', { label: '__name__', selector: '{__name__=~"n1|n2|o1|t1"}' }])
    expect(m.find('templates-no-prometheus')).toBeNull()
    expect(cards(m)).toEqual(['tempo', 'nodes'])
  })

  it('keeps a card with only an optional metric missing usable and names it, and says nothing of it when seen or when the list is cut', async () => {
    const nodes = () => mounted!.findAll((n) => n.attributes['data-template'] === 'nodes')[0]
    const notSeen = () => mounted!.findAll((n) => n.attributes['data-testid'] === 'template-not-seen')
    state.names = ['n1']
    await draw()
    expect(nodes().attributes['data-state']).toBe('have')
    expect(notSeen()).toHaveLength(1)
    await mounted?.unmount()
    state.names = ['n1', 'n2']
    await draw()
    expect(notSeen()).toHaveLength(0)
    await mounted?.unmount()
    state.labels.mockImplementation(async () => ({ available: true, values: ['n1'], truncated: true }))
    await draw()
    expect(notSeen()).toHaveLength(0)
  })

  it('says a template is in use as soon as a dashboard is made from it', async () => {
    state.names = ['t1', 'o1']
    const m = await draw()
    const states = () => m.findAll((n) => n.attributes['data-testid'] === 'template-card').map((n) => n.attributes['data-state'])
    expect(states().slice(0, 2)).toEqual(['have', 'have'])
    await m.click(m.findAll((n) => n.attributes['data-testid'] === 'template-use')[0])
    await m.settle()
    expect(states().slice(0, 2)).toEqual(['inUse', 'have'])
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
