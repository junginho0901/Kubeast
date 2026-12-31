import { mount, type Mounted, type FakeNode } from '@/testing/renderTest'

import { act, createElement, type ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ListFilterRow } from '@/components/ListFilterRow'
import { NamespaceFilters } from '@/components/NamespaceFilters'
import { NamespacePicker } from '@/components/NamespacePicker'
import { SearchInput } from '@/components/ui/SearchInput'
import en from '@/i18n/locales/en.json'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import Pods from './Pods'

// The label choice of the Pods screen: names, then values, or a typed condition; the address holds the conditions.

const state = vi.hoisted(() => ({
  pages: [] as Array<Record<string, unknown>>,
  labels: [] as Array<Record<string, unknown>>,
  answer: (() => ({})) as (params: { key?: string; q?: string }) => unknown,
  refuse: null as Error | null,
}))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  const own: Record<string, unknown> = {
    getPodPage: async (params: Record<string, unknown>) => {
      state.pages.push(params)
      if (state.refuse) throw state.refuse
      return { items: [], total: 0, stats: { total: 0, top_reasons: [] }, revision: '', source: 'list' }
    },
    getPodLabels: async (params: { key?: string; q?: string }) => {
      state.labels.push(Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)))
      const answer = state.answer(params)
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  return { ...real, api: new Proxy(own, { get: (o, name: string) => o[name] ?? (async () => []) }) }
})
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false, clusterNamespaces: null, namespacesOn: () => null }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false, useCanCreate: () => false }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ResourceYamlCreateDialog', () => ({ default: () => null }))
vi.mock('@/components/ui/TablePagination', () => ({ ListPager: () => null }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: null, bodyRef: null, theadRef: null, firstRowRef: null, rowsPerPage: 50 }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const names = { ready: true, names: [{ key: 'tier', pods: 3, values: 2 }, { key: 'env', pods: 1, values: 1 }], total: 2 }
const values = { ready: true, key: 'tier', values: [{ value: 'web', pods: 2 }, { value: 'api', pods: 1 }], total: 2 }

let address = ''
let goTo: NavigateFunction
function Address() {
  goTo = useNavigate()
  address = useLocation().search
  return null
}

let screen: Mounted | undefined
async function open(at = '/workloads/pods'): Promise<Mounted> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const el: ReactElement = createElement(MemoryRouter, { initialEntries: [at] }, createElement(I18nextProvider, { i18n },
    createElement(QueryClientProvider, { client }, createElement(Pods), createElement(Address))))
  screen = await mount(el)
  await screen.settle()
  return screen
}
const all = (m: Mounted, id: string): FakeNode[] => m.findAll((n) => n.attributes?.['data-testid'] === id)
const valued = (m: Mounted, id: string, value: string) => all(m, id).find((n) => n.attributes['data-value'] === value)!
const press = async (m: Mounted, n: FakeNode) => { await m.click(n); await m.settle() }
const pause = async (m: Mounted) => { await act(async () => { await new Promise((r) => setTimeout(r, 450)) }); await m.settle() }
const labelsInAddress = () => new URLSearchParams(address).get('labels')
const pick = async (m: Mounted, key: string, value: string) => {
  await press(m, m.find('pods-labels')!)
  await press(m, valued(m, 'label-name', key))
  await press(m, valued(m, 'label-value', value))
}
const type = async (m: Mounted, text: string) => { await m.change(m.find('label-typed'), text) }
const chips = (m: Mounted) => m.findAll((n) => n.attributes?.class?.split(' ').includes('chip-remove') ?? false).map((n) => n.attributes['aria-label'])

beforeEach(() => {
  state.pages = []
  state.labels = []
  state.refuse = null
  state.answer = ({ key }) => (key ? values : names)
})
afterEach(async () => { await screen?.unmount() })

describe('the label choice', () => {
  it('asks nothing until opened, once for the names and once for a name\'s values', async () => {
    const m = await open('/workloads/pods?namespace=shop')
    expect(state.labels).toEqual([])
    await pick(m, 'tier', 'web')
    expect(state.labels).toEqual([{ namespace: 'shop' }, { namespace: 'shop', key: 'tier' }])
    expect(labelsInAddress()).toBe('tier=web')
    expect(state.pages.at(-1)?.label_selector).toBe('tier=web')
    expect(chips(m)).toEqual(['Remove tier=web'])
    expect(m.find('pods-labels')!.textContent).toBe('1 label filter')
    expect(m.find('label-name')).toBeNull()
  })

  it('says and sends nothing while a condition is typed; Add judges it and a change clears the words (V1)', async () => {
    const m = await open()
    await press(m, m.find('pods-labels')!)
    const [pages, labels] = [state.pages.length, state.labels.length]
    await type(m, 'tier!')
    await pause(m)
    expect([state.pages.length, state.labels.length]).toEqual([pages, labels])
    expect(m.find('label-problem')).toBeNull()
    await type(m, 'env=!dev')
    await press(m, m.find('label-add')!)
    expect(m.find('label-problem')!.textContent).toBe('Not a valid label value: !dev')
    expect(state.pages.length).toBe(pages)
    await type(m, 'env=!de')
    expect(m.find('label-problem')).toBeNull()
    await type(m, 'env!=dev, tier in (web,api), env!=dev')
    await press(m, m.find('label-add')!)
    expect(labelsInAddress()).toBe('env!=dev,tier in (web, api)')
    expect(state.pages.length).toBe(pages + 1)
    expect(m.text()).toContain(en.pods.labels.all)
  })

  it('replaces a name\'s value, takes it off when pressed again, and leaves other operators (V2)', async () => {
    const m = await open('/workloads/pods?labels=tier%21%3Ddb')
    await pick(m, 'tier', 'web')
    expect(labelsInAddress()).toBe('tier!=db,tier=web')
    await pick(m, 'tier', 'api')
    expect(labelsInAddress()).toBe('tier!=db,tier=api')
    await pick(m, 'tier', 'api')
    expect(labelsInAddress()).toBe('tier!=db')
  })

  it('keeps the other parameters of the address, and a chip or the link takes conditions off (V3)', async () => {
    const m = await open('/workloads/pods?namespace=shop&state=ready&labels=tier%3D%3Dweb%2C%21canary')
    expect(state.pages[0].label_selector).toBe('tier=web,!canary')
    await press(m, m.findAll((n) => n.attributes?.['aria-label'] === 'Remove tier=web')[0])
    expect(address).toBe('?namespace=shop&state=ready&labels=%21canary')
    await press(m, m.find('pods-labels-clear')!)
    expect(address).toBe('?namespace=shop&state=ready')
    expect(state.pages.at(-1)?.label_selector).toBeUndefined()
    expect(m.find('pods-label-chips')).toBeNull()
  })

  it('asks for no list when the address cannot be read, and shows none (V4)', async () => {
    const m = await open('/workloads/pods?labels=a%3D%21b')
    expect(state.pages).toEqual([])
    expect(m.text()).toContain('The label condition in the address cannot be read: a=!b')
    expect(m.find('pods-stat-cards')).toBeNull()
    expect(m.findAll((n) => n.nodeName === 'TABLE')).toEqual([])
    await press(m, m.find('pods-labels-clear')!)
    expect(state.pages.length).toBe(1)
    expect(m.findAll((n) => n.nodeName === 'TABLE').length).toBe(1)
  })

  it('tells no rows yet, a refusal, a failure and no labels apart, the typed condition always there (V5)', async () => {
    const answers: unknown[] = [
      { ready: false },
      Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'pods is forbidden' } } }),
      new Error('Network Error'),
      { ready: true, names: [], total: 0 },
    ]
    const said: string[] = []
    for (const answer of answers) {
      state.answer = () => answer
      const m = await open()
      await press(m, m.find('pods-labels')!)
      said.push(m.find('labels-state')!.textContent)
      expect(m.find('label-typed')).not.toBeNull()
      await m.unmount()
    }
    expect(said).toEqual([
      en.pods.labels.notReady,
      'Could not read the labels: pods is forbidden',
      'Could not read the labels: Network Error',
      en.pods.labels.none,
    ])
    screen = undefined
  })

  it('searches a cut list on the server and a whole one here', async () => {
    const m = await open()
    await press(m, m.find('pods-labels')!)
    const box = (at: Mounted) => at.findAll((n) => n.attributes?.['aria-label'] === en.pods.labels.searchNames && n.nodeName === 'INPUT')[0]
    await m.change(box(m), 'ti')
    await pause(m)
    expect(state.labels).toHaveLength(1)
    expect(all(m, 'label-name').map((n) => n.attributes['data-value'])).toEqual(['tier'])
    await m.unmount()

    state.labels = []
    state.answer = ({ q }) => (q ? { ...names, names: [names.names[1]], total: 1 } : { ...names, total: 700 })
    const cut = await open()
    await press(cut, cut.find('pods-labels')!)
    expect(cut.find('labels-more')!.textContent).toBe('2 of 700 shown. Search to narrow.')
    await cut.change(box(cut), 'en')
    await pause(cut)
    expect(state.labels).toEqual([{}, { q: 'en' }])
    expect(all(cut, 'label-name').map((n) => n.attributes['data-value'])).toEqual(['env'])
  })

  it('says it cannot read a condition the server refused though the screen read it', async () => {
    state.refuse = Object.assign(new Error('x'), { response: { status: 400, data: { detail: 'label_selector: no' } } })
    const m = await open('/workloads/pods?labels=a')
    expect(m.find('pods-labels-refused')!.textContent).toBe(en.pods.labels.badForm)
    expect(m.text()).not.toContain('label_selector: no')
  })
})

describe('the label choice, what it keeps and where the focus is', () => {
  it('asks again for the namespaces then chosen, two or more as namespaces=', async () => {
    const m = await open('/workloads/pods?namespace=shop')
    await press(m, m.find('pods-labels')!)
    await press(m, m.find('pods-labels')!)
    await act(async () => { await goTo('/workloads/pods?namespace=web,shop') })
    await m.settle()
    await press(m, m.find('pods-labels')!)
    expect(state.labels).toEqual([{ namespace: 'shop' }, { namespaces: 'shop,web' }])
  })

  it('says no results, not no items, when the conditions match nothing', async () => {
    const m = await open('/workloads/pods?labels=tier%3Dweb')
    expect(m.text()).toContain(en.common.noSearchResults)
  })

  it('moves the focus to the button when a chip or the link takes a condition off', async () => {
    const m = await open('/workloads/pods?labels=tier%3Dweb%2Cenv%3Dprod')
    const focus = vi.spyOn(m.find('pods-labels') as unknown as { focus: () => void }, 'focus')
    await press(m, m.findAll((n) => n.attributes?.['aria-label'] === 'Remove tier=web')[0])
    expect(focus).toHaveBeenCalledTimes(1)
    await press(m, m.find('pods-labels-clear')!)
    expect(focus).toHaveBeenCalledTimes(2)
  })

  it('is one Tab stop whose rows the arrows move between', async () => {
    const m = await open()
    await press(m, m.find('pods-labels')!)
    const stops = () => all(m, 'label-name').map((n) => m.props(n).tabIndex)
    expect(stops()).toEqual([0, -1])
    const rows = [{ focus: vi.fn() }, { focus: vi.fn() }]
    const list = m.findAll((n) => typeof m.props(n).onKeyDown === 'function' && m.props(n).role === 'group')[0]
    const onKeyDown = m.props(list).onKeyDown as (e: unknown) => void
    const key = async (name: string) => { await act(async () => { onKeyDown({ key: name, preventDefault() {}, currentTarget: { querySelectorAll: () => rows } }) }) }
    await key('End')
    expect(rows[1].focus).toHaveBeenCalledTimes(1)
    expect(stops()).toEqual([-1, 0])
    await key('Home')
    expect(rows[0].focus).toHaveBeenCalledTimes(1)
    expect(stops()).toEqual([0, -1])
  })

  it('says a count that stopped at 1000 as 1000+', async () => {
    state.answer = () => ({ ready: true, names: [{ key: 'job-name', pods: 5000, values: 1000 }], total: 1 })
    const m = await open()
    await press(m, m.find('pods-labels')!)
    expect(valued(m, 'label-name', 'job-name').textContent).toContain('1000+ values')
  })

  it('asks again while the rows are not there, and stops once they are', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let ready = false
      state.answer = () => (ready ? names : { ready: false })
      const m = await open()
      await press(m, m.find('pods-labels')!)
      expect(state.labels).toHaveLength(1)
      ready = true
      await act(async () => { await vi.advanceTimersByTimeAsync(5_100) })
      await m.settle()
      expect(state.labels).toHaveLength(2)
      expect(all(m, 'label-name')).toHaveLength(2)
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
      expect(state.labels).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the search row of the other lists', () => {
  it('is drawn as before without a control beside the search (V6)', () => {
    const props = { searchQuery: '', setSearchQuery: () => {}, selectedNamespace: 'all', setSelectedNamespace: () => {}, namespaces: [], searchPlaceholder: 'Search', allNamespacesLabel: 'All' }
    const draw = (el: ReactElement) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))
    expect(draw(createElement(NamespaceFilters, props))).toBe(draw(createElement(ListFilterRow, {
      search: createElement(SearchInput, { size: 'small', 'aria-label': 'Search', placeholder: 'Search', value: '', onValueChange: () => {}, className: 'w-full' }),
      namespace: createElement(NamespacePicker, { namespaces: [], selected: [], onChange: () => {}, allLabel: 'All', size: 'small' }),
    })))
  })
})
