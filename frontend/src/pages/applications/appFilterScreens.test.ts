import { mount, type Mounted, type FakeNode } from '@/testing/renderTest'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { act, createElement, useState, type ReactElement } from 'react'
import { focusManager, QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { READING_LIMIT_MS } from '@/services/appReading'
import { queryDefaults } from '@/services/queryDefaults'
import { GATHER_MS, useAppFilter } from '@/hooks/useAppFilter'
import CronJobs from '@/pages/workloads/CronJobs'
import DaemonSets from '@/pages/workloads/DaemonSets'
import Deployments from '@/pages/workloads/Deployments'
import HPAs from '@/pages/workloads/HPAs'
import Jobs from '@/pages/workloads/Jobs'
import PDBs from '@/pages/workloads/PDBs'
import Pods from '@/pages/workloads/Pods'
import ReplicaSets from '@/pages/workloads/ReplicaSets'
import StatefulSets from '@/pages/workloads/StatefulSets'
import VPAs from '@/pages/workloads/VPAs'

const state = vi.hoisted(() => ({
  members: [] as unknown[],
  asked: [] as Array<{ resource: string; names?: string[]; refresh?: boolean }>,
  pages: [] as Array<Record<string, unknown>>,
  page: {} as unknown,
  // answered before `page`, one each
  pageQueue: [] as unknown[],
  rows: [] as Array<{ name: string; namespace: string }>,
  can: false,
  delay: 0,
  listDelay: 0,
  at: [] as number[],
  ai: null as { data: { application_not_read?: number } } | null,
}))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  const own: Record<string, unknown> = {
    getAppMembers: async (params: { resource: string; names?: string[] }) => {
      state.asked.push(params)
      state.at.push(Date.now())
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay))
      const next = state.members.length > 1 ? state.members.shift() : state.members[0]
      if (next instanceof Error) throw next
      return next
    },
    getPodPage: async (params: Record<string, unknown>) => {
      state.pages.push(params)
      let next = state.pageQueue.length ? state.pageQueue.shift() : state.page
      if (typeof next === 'function') next = next(params)
      if (next instanceof Error) throw next
      return next
    },
  }
  const list = /^get(All)?(Deployments|StatefulSets|DaemonSets|ReplicaSets|Jobs|CronJobs|HPAs|VPAs|PDBs)$/
  const rowsOf = async (ns?: unknown) => {
    if (state.listDelay) await new Promise((r) => setTimeout(r, state.listDelay))
    return state.rows.filter((r) => typeof ns !== 'string' || r.namespace === ns)
  }
  return { ...real, api: new Proxy(own, { get: (o, name: string) => o[name] ?? (list.test(name) ? rowsOf : async () => []) }) }
})
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: { source?: string; data: { application_not_read?: number } } | null) => { if (s && (s.source ?? 'base') === 'base') state.ai = s } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => state.can, clusterNamespaces: null, namespacesOn: () => null }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false, useCanCreate: () => false }))
vi.mock('@/components/CreateNeedsNamespace', () => ({ CreateNeedsNamespace: () => null }))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => {}, LIST_GATHER_MS: 100 }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ResourceYamlCreateDialog', () => ({ default: () => null }))
vi.mock('@/components/ui/TablePagination', () => ({ ListPager: () => null }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: null, bodyRef: null, theadRef: null, firstRowRef: null, rowsPerPage: 50 }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const made = '2026-12-29T00:00:00Z'
const seconds = Date.parse(made) / 1000
const answer = (rows: Record<string, [number, number]>) => ({
  apps: [{ key: 'shop/a', name: 'a', namespace: 'shop', source: 'helm', count: 1 }, { key: 'shop/b', name: 'b', namespace: 'shop', source: 'helm', count: 1 }],
  rows: { shop: rows }, none: 0, not_read: 0, read_at: made,
})
const failed = (status: number, code?: string) => Object.assign(new Error('failed'), { response: { status, data: { code, detail: 'why' } } })

type Row = { name: string; namespace: string; created_at: string }
const row = (name: string): Row => ({ name, namespace: 'shop', created_at: made })
let setRows: (rows: Row[]) => void
let pick: (app: string) => void
let listed: Row[] = []

function Probe({ resource = 'deployments' }: { resource?: string }) {
  const [rows, set] = useState<Row[]>(listed)
  const [, setParams] = useSearchParams()
  setRows = set
  pick = (app) => setParams({ app })
  const filter = useAppFilter(resource, { namespace: 'all', rows, listKey: ['probe'] })
  return createElement('div', null, filter.picker, filter.notes,
    createElement('p', { 'data-testid': 'rows' }, filter.rows ? filter.rows.map((r) => r.name).join(',') : 'unread'))
}

let screen: Mounted | undefined
async function open(el: ReactElement, at: string, client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })): Promise<Mounted> {
  screen = await mount(createElement(MemoryRouter, { initialEntries: [at] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, el))))
  await screen.settle()
  return screen
}
const all = (m: Mounted, id: string): FakeNode[] => m.findAll((n) => n.attributes?.['data-testid'] === id)
const shown = (m: Mounted) => all(m, 'rows')[0].textContent
const wait = async (m: Mounted, ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  await m.settle()
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  listed = [row('web'), row('api')]
  state.members = [answer({ web: [0, seconds], api: [1, seconds] })]
  state.asked = []
  state.pages = []
  state.page = { items: [], total: 0, stats: { total: 0, top_reasons: [] }, revision: '', source: 'list' }
  state.pageQueue = []
  state.rows = []
  state.can = false
  state.delay = 0
  state.listDelay = 0
  state.at = []
  state.ai = null
})
afterEach(async () => {
  await screen?.unmount()
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

const SCREENS = [Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, HPAs, VPAs, PDBs]

describe('the lists without a filter', () => {
  it('ask nothing about applications (F3)', async () => {
    for (const Screen of SCREENS) {
      await open(createElement(Screen), '/list')
      await screen!.unmount()
    }
    expect(state.asked).toEqual([])
    expect(state.pages.every((p) => p.app === undefined && p.refresh === undefined)).toBe(true)
  })
})

describe('the search row', () => {
  it('holds the search box, the namespaces and the application choice on every list', async () => {
    for (const Screen of SCREENS) {
      const m = await open(createElement(Screen), '/list')
      const rows = all(m, 'list-filter-row')
      expect(rows).toHaveLength(1)
      const [search, , app] = rows[0].childNodes
      expect(rows[0].childNodes).toHaveLength(3)
      expect(search.attributes.class).toContain('lg:col-span-2')
      expect(app.childNodes).toContain(all(m, 'app-picker')[0].parentNode)
      await m.unmount()
    }
  })

  it('writes a label source short in the picker, the full label in the row\'s title', async () => {
    const apps = ['part-of', 'instance', 'name', 'argocd', 'helm'].map((source) => ({ key: `shop/${source}`, name: `by-${source}`, namespace: 'shop', source, count: 1 }))
    state.members = [{ ...answer({ web: [0, seconds] }), apps, rows: { shop: Object.fromEntries(apps.map((_, i) => [`o${i}`, [i, seconds]])) } }]
    listed = apps.map((_, i) => row(`o${i}`))
    const m = await open(createElement(Probe), '/list')
    await m.click(all(m, 'app-picker')[0])
    await m.settle()
    const option = (source: string) => all(m, 'app-picker-option').find((n) => n.attributes?.['data-value'] === `shop/${source}`)!
    for (const source of ['part-of', 'instance', 'name']) {
      expect(option(source).textContent).toBe(`by-${source}${source} · 1`)
      expect(option(source).attributes.title).toBe(`by-${source} · app.kubernetes.io/${source}`)
    }
    expect(option('argocd').textContent).toContain('Argo CD · 1')
    expect(option('helm').attributes.title).toBe('by-helm')
  })

  it('leaves no element under the row when the filter has nothing to say', async () => {
    const m = await open(createElement(Probe), '/list')
    const picker = all(m, 'app-picker')[0].parentNode!
    expect(picker.parentNode!.childNodes).toHaveLength(2)
  })
})

describe('a list the browser filters', () => {
  it('reads once, and another application is picked without a read (F4)', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    expect(shown(m)).toBe('web')
    await act(async () => { pick('shop/b') })
    await m.settle()
    expect(shown(m)).toBe('api')
    expect(state.asked).toHaveLength(1)
  })

  it('hides a new row until its application is read, asked by name (F5)', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    state.members = [{ ...answer({ mine: [0, seconds], theirs: [1, seconds] }) }]
    await act(async () => { setRows([...listed, row('mine'), row('theirs'), row('gone')]) })
    expect(shown(m)).toBe('web')
    await wait(m, GATHER_MS + 100)
    expect(state.asked[1].names).toEqual(['shop/mine', 'shop/theirs', 'shop/gone'])
    expect(shown(m)).toBe('web,mine')
    await wait(m, GATHER_MS * 3)
    expect(state.asked).toHaveLength(2)
  })

  it('takes an object of the same name made later for another, never shown in the old one\'s list (F19)', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await act(async () => { setRows([{ ...row('web'), created_at: '2026-12-29T01:00:00Z' }, row('api')]) })
    expect(shown(m)).toBe('')
  })

  it('puts an answer by name together by the application\'s key, not its place (F28)', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    const by = answer({ mine: [1, seconds] })
    state.members = [{ ...by, apps: [...by.apps].reverse() }]
    await act(async () => { setRows([...listed, row('mine')]) })
    await wait(m, GATHER_MS + 100)
    expect(shown(m)).toBe('web,mine')
  })

  it('says how many objects are left out because their application could not be told', async () => {
    state.members = [{ ...answer({ web: [0, seconds], api: [-2, seconds] }), not_read: 1 }]
    const m = await open(createElement(Probe), '/list?app=shop/a')
    expect(all(m, 'app-filter-not-told')[0].textContent).toContain('1 objects')
  })

  it('asks a new Not read object after 10 seconds and twice more a minute apart, then stops (F28)', async () => {
    vi.setSystemTime(new Date(Date.parse(made) + 60_000))
    state.members = [answer({ web: [-2, seconds], api: [1, seconds] })]
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await wait(m, 10_100)
    expect(state.asked.map((a) => a.names)).toEqual([undefined, ['shop/web']])
    await wait(m, 60_100)
    await wait(m, 60_100)
    expect(state.asked).toHaveLength(4)
    await wait(m, 120_000)
    expect(state.asked).toHaveLength(4)
  })

  it('asks an old Not read PVC or PV like a new one, three times, and no other old object (F28)', async () => {
    vi.setSystemTime(new Date(Date.parse(made) + 86_400_000))
    state.members = [answer({ web: [-2, seconds], api: [1, seconds] })]
    for (const [resource, asks] of [['deployments', 1], ['persistentvolumeclaims', 4], ['persistentvolumes', 4]] as const) {
      state.asked = []
      const m = await open(createElement(Probe, { resource }), '/list?app=shop/a')
      await wait(m, 10_100)
      await wait(m, 60_100)
      await wait(m, 60_100)
      await wait(m, 120_000)
      expect(state.asked, resource).toHaveLength(asks)
      await m.unmount()
    }
  })

  it('asks by name only while the tab is looked at', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    focusManager.setFocused(false)
    await act(async () => { setRows([...listed, row('new')]) })
    await wait(m, GATHER_MS * 3)
    expect(state.asked).toHaveLength(1)
    await act(async () => { focusManager.setFocused(true) })
    await wait(m, GATHER_MS + 100)
    expect(state.asked[1].names).toEqual(['shop/new'])
  })

  it('reads the whole list no more often than ten times the last read took (F6)', async () => {
    state.delay = 1_000
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await wait(m, 1_100)
    for (let turn = 0; turn < 15; turn++) {
      await act(async () => { setRows([...listed, ...Array.from({ length: 60 }, (_, i) => row(`t${turn}n${i}`))]) })
      await wait(m, 2_000)
    }
    const full = state.at.filter((_, i) => !state.asked[i].names)
    expect(full.length).toBeGreaterThan(1)
    for (let i = 2; i < full.length; i++) expect(full[i] - full[i - 1]).toBeGreaterThanOrEqual(10_000)
  })

  it('stops asking when a 202 is followed by a failure (F20)', async () => {
    state.members = [{ reading: true }, failed(503)]
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await wait(m, 2_100)
    await wait(m, 20_000)
    expect(state.asked).toHaveLength(2)
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
    expect(all(m, 'app-filter-reading')).toHaveLength(0)
  })

  it('reads again with the list read as a whole, and not for a row put in by the watch (RESYNC)', async () => {
    let client!: QueryClient
    function Listed() {
      client = useQueryClient()
      const { data } = useQuery({ queryKey: ['probe'], queryFn: async () => [...listed] })
      const filter = useAppFilter('deployments', { namespace: 'all', rows: data, listKey: ['probe'] })
      return createElement('div', null, filter.picker, filter.notes)
    }
    const m = await open(createElement(Listed), '/list?app=shop/a')
    expect(state.asked).toHaveLength(1)
    await act(async () => { client.setQueryData(['probe'], [...listed]) })
    await m.settle()
    expect(state.asked).toHaveLength(1)
    await act(async () => { await client.invalidateQueries({ queryKey: ['probe'] }) })
    await m.settle()
    expect(state.asked).toHaveLength(2)
  })

  it('asks the Not read objects due together at once, and nothing once the filter is off (F28, F29)', async () => {
    vi.setSystemTime(new Date(Date.parse(made) + 60_000))
    const names = Array.from({ length: 40 }, (_, i) => `job${i}`)
    listed = names.map(row)
    state.members = [answer(Object.fromEntries(names.map((n) => [n, [-2, seconds] as [number, number]])))]
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await wait(m, 10_100)
    expect(state.asked).toHaveLength(2)
    expect(state.asked[1].names).toHaveLength(40)
    await act(async () => { pick('') })
    await wait(m, 120_000)
    expect(state.asked).toHaveLength(2)
  })

  it('reads the whole list for more than 50 Not read objects', async () => {
    vi.setSystemTime(new Date(Date.parse(made) + 60_000))
    const names = Array.from({ length: 60 }, (_, i) => `job${i}`)
    listed = names.map(row)
    state.members = [answer(Object.fromEntries(names.map((n) => [n, [-2, seconds] as [number, number]])))]
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await wait(m, 10_100)
    expect(state.asked).toHaveLength(2)
    expect(state.asked[1].names).toBeUndefined()
  })

  it('reads the whole list again past 50 new rows (F6)', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    await act(async () => { setRows([...listed, ...Array.from({ length: 60 }, (_, i) => row(`n${i}`))]) })
    await wait(m, GATHER_MS + 100)
    expect(state.asked).toHaveLength(2)
    expect(state.asked[1].names).toBeUndefined()
  })

  it('says how many it could not read', async () => {
    const m = await open(createElement(Probe), '/list?app=shop/a')
    state.members = [failed(500)]
    await act(async () => { setRows([...listed, row('new')]) })
    await wait(m, GATHER_MS + 100)
    expect(all(m, 'app-filter-unread')[0].textContent).toContain('1')
  })

  it('asks again after a 202, without refresh (F20)', async () => {
    state.members = [{ reading: true }, { reading: true }, answer({ web: [0, seconds] })]
    const m = await open(createElement(Probe), '/list?app=shop/a')
    expect(shown(m)).toBe('unread')
    expect(all(m, 'app-filter-reading')).toHaveLength(1)
    await wait(m, 2_100)
    await wait(m, 2_100)
    expect(shown(m)).toBe('web')
    expect(state.asked.every((a) => !a.refresh)).toBe(true)
  })

  it('words each failure and offers to clear the filter, with no list in place of it', async () => {
    for (const [error, words] of [
      [failed(503, 'app_filter_busy'), 'The application filter is busy.'],
      [failed(422, 'too_many_objects'), 'too many objects'],
      [failed(403), 'You do not have permission'],
      [failed(500), 'Could not read the applications'],
    ] as const) {
      state.members = [error]
      const m = await open(createElement(Probe), '/list?app=shop/a')
      expect(all(m, 'app-filter-failure')[0].textContent).toContain(words)
      expect(shown(m)).toBe('unread')
      await m.click(all(m, 'app-filter-clear')[0])
      expect(shown(m)).toBe('web,api')
      await m.unmount()
    }
  })
})

describe('the Pods list', () => {
  const stats = { total: 7, ready: 7, not_ready: 0, pending: 0, terminating: 0, error: 0, restarted: 0, completed: 0, top_reasons: [] }

  it('tells the AI how many Pods are not read when "Not read" is chosen', async () => {
    state.members = [{ ...answer({}), not_read: 3 }]
    state.page = { items: [], total: 3, stats: { ...stats, total: 3 }, revision: '', source: 'list', filters: { app: '(not read)' } }
    await open(createElement(Pods), '/list?app=(not%20read)')
    expect(state.ai?.data.application_not_read).toBe(3)
  })

  it('says of no application mark only over rows: none for 0 Pods, an old server or a refused page', async () => {
    const zone = { name: 'zone', namespace: 'shop', created_at: made, phase: 'Running', status: 'Running', ready: '1/1', restart_count: 0, containers: [] }
    for (const [page, lines] of [
      [{ items: [zone], total: 1, stats, revision: '', source: 'list', filters: { app: '(none)' } }, 1],
      [{ items: [], total: 0, stats, revision: '', source: 'list', filters: { app: '(none)' } }, 0],
      [{ items: [zone], total: 1, stats, revision: '', source: 'list', filters: {} }, 0],
      [failed(403), 0],
    ] as const) {
      state.page = page
      const m = await open(createElement(Pods), '/list?app=(none)')
      expect(all(m, 'app-filter-no-mark')).toHaveLength(lines)
      await m.unmount()
    }
  })

  it('sends the application with the page and counts what the server says it applied it to (F1)', async () => {
    state.page = { items: [], total: 7, stats, revision: '', source: 'list', filters: { app: 'shop/a' } }
    const m = await open(createElement(Pods), '/list?app=shop/a')
    expect(state.pages[0].app).toBe('shop/a')
    expect(all(m, 'pods-stat-cards')[0].textContent).toContain('7')
  })

  const pod = (name: string) => ({ name, namespace: 'shop', created_at: made, phase: 'Running', status: 'Running', ready: '1/1', restart_count: 0, containers: [] })

  it('shows not one row of a server that does not filter by application, and offers to clear (F8)', async () => {
    state.page = { items: [pod('zone'), pod('ztwo'), pod('zthree')], total: 3, stats: { ...stats, total: 3 }, revision: '', source: 'list', filters: {} }
    const m = await open(createElement(Pods), '/list?app=shop/a')
    expect(m.text()).not.toContain('zone')
    expect(all(m, 'pods-no-app-filter')[0].textContent).toContain('This server does not filter by application.')
    expect(all(m, 'app-filter-clear')).toHaveLength(1)
    expect(all(m, 'bulk-check')).toHaveLength(0)
    // the cards count nothing of that answer
    expect(all(m, 'pods-stat-cards')[0].textContent).not.toContain('3')
  })

  const echo = (params: Record<string, unknown>) => ({ items: [pod('zone')], total: 9, stats: { ...stats, total: 9 }, revision: '', source: 'list', filters: { app: params.app } })
  const choose = async (m: Mounted) => {
    await act(async () => { (m.props(all(m, 'bulk-check')[0]).onChange as (e: unknown) => void)({ target: { checked: true } }) })
    expect(all(m, 'bulk-clear')).toHaveLength(1)
  }
  const press = (m: Mounted, found: (n: FakeNode) => boolean) => m.click(m.findAll((n) => !!m.props(n).onClick && found(n))[0])

  it('drops the choice when the server stops filtering by application', async () => {
    state.can = true
    state.page = echo
    const m = await open(createElement(Pods), '/list?app=shop/a')
    await choose(m)
    state.page = { ...echo({ app: 'shop/a' }), filters: {} }
    await press(m, (n) => n.attributes?.title === 'Force refresh')
    await wait(m, 1_000)
    expect(all(m, 'bulk-clear')).toHaveLength(0)
  })

  it('takes the choice off the screen with the table', async () => {
    state.can = true
    state.page = echo
    const m = await open(createElement(Pods), '/list?app=shop/a')
    await choose(m)
    state.page = failed(503, 'app_filter_busy')
    await press(m, (n) => n.textContent.trim() === 'Name')
    await wait(m, 1_000)
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
    expect(all(m, 'bulk-clear')).toHaveLength(0)
  })

  it('waits out a 202 at the first read, its cards counting nothing (F20)', async () => {
    state.page = echo
    state.pageQueue = [{ reading: true }, { reading: true }]
    const m = await open(createElement(Pods), '/list?app=shop/a')
    expect(all(m, 'pods-stat-cards')[0].textContent).not.toContain('9')
    await wait(m, 2_100)
    await wait(m, 2_100)
    expect(m.text()).toContain('zone')
  })

  it('ends a lasting 202 at the reading limit, not twice that', async () => {
    state.page = { reading: true }
    const client = new QueryClient({ defaultOptions: { queries: { ...queryDefaults, gcTime: 0 } } })
    const m = await open(createElement(Pods), '/list?app=shop/a', client)
    await wait(m, READING_LIMIT_MS + 4_000)
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
  })

  it('leaves a failure that is not the filter\'s to the table (F7)', async () => {
    state.page = failed(400)
    let m = await open(createElement(Pods), '/list?app=shop/a')
    expect(all(m, 'app-filter-failure')).toHaveLength(0)
    await m.unmount()
    state.page = failed(503, 'app_filter_busy')
    m = await open(createElement(Pods), '/list?app=shop/a')
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
  })

  it('says that the applications could not be read, over the page that was', async () => {
    state.members = [failed(500)]
    state.page = echo
    const m = await open(createElement(Pods), '/list?app=shop/a')
    expect(all(m, 'app-filter-failure')[0].textContent).toContain('Could not read the applications: why')
    expect(m.text()).toContain('zone')
  })

  it('says once that the applications could not be read again on a Refresh, the page staying', async () => {
    state.page = echo
    const m = await open(createElement(Pods), '/list?app=shop/a')
    expect(all(m, 'app-filter-failure')).toHaveLength(0)
    state.members = [failed(500)]
    await m.click(m.findAll((n) => n.attributes?.title === 'Force refresh')[0])
    await wait(m, 1_000)
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
    expect(all(m, 'app-filter-failure')[0].textContent).toContain('Could not read the applications: why')
    expect(all(m, 'refresh-failed')).toHaveLength(0)
    expect(m.text()).toContain('zone')
  })

  it('says one failure when a Refresh reads neither the page nor the applications', async () => {
    state.page = echo
    const m = await open(createElement(Pods), '/list?app=shop/a')
    state.page = failed(503, 'app_filter_busy')
    state.members = [failed(503, 'app_filter_busy')]
    await m.click(m.findAll((n) => n.attributes?.title === 'Force refresh')[0])
    await wait(m, 1_000)
    expect(state.asked).toHaveLength(2)
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
    expect(all(m, 'refresh-failed')).toHaveLength(0)
    expect(m.text()).toContain('zone')
  })

  it('puts refresh=1 on one request of a pressed Refresh, the repeats without it (F21)', async () => {
    state.page = { items: [pod('zone')], total: 1, stats: { ...stats, total: 1 }, revision: '', source: 'list', filters: { app: 'shop/a' } }
    const m = await open(createElement(Pods), '/list?app=shop/a')
    state.pageQueue = [{ reading: true }]
    await m.click(m.findAll((n) => n.attributes?.title === 'Force refresh')[0])
    await wait(m, 3_000)
    expect(state.pages.filter((p) => p.refresh === '1')).toHaveLength(1)
    expect(m.text()).toContain('zone')
  })

  it('starts the choice over with another application (F9)', async () => {
    state.can = true
    state.page = { items: [pod('zone')], total: 1, stats: { ...stats, total: 1 }, revision: '', source: 'list', filters: { app: 'shop/a' } }
    await chooseThenPick(Pods)
  })
})

async function chooseThenPick(Screen: () => ReactElement) {
  const m = await open(createElement(Screen), '/list?app=shop/a')
  await act(async () => { (m.props(all(m, 'bulk-check')[0]).onChange as (e: unknown) => void)({ target: { checked: true } }) })
  expect(all(m, 'bulk-clear')).toHaveLength(1)
  await m.click(all(m, 'app-picker')[0])
  await m.settle()
  await m.click(all(m, 'app-picker-option').find((n) => n.attributes?.['data-value'] === 'shop/b')!)
  await m.settle()
  expect(all(m, 'bulk-clear')).toHaveLength(0)
}

const BROWSER = { Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, HPAs, VPAs, PDBs }

describe('each list the browser filters', () => {
  const listRow = (name: string, namespace = 'shop') => ({
    name, namespace, created_at: made, status: 'Available', replicas: 1, ready_replicas: 1, desired: 1, current: 1, active: 0, succeeded: 0,
    images: [], containers: [], selector: {}, labels: {}, metrics: [], conditions: [], schedule: '* * * * *', suspend: false,
  })
  const inShop = answer({ zweb: [0, seconds], zapi: [1, seconds], zlone: [-1, seconds] })
  const both = { ...inShop, rows: { ...inShop.rows, pay: { zpay: [0, seconds] as [number, number] } }, none: 1 }

  beforeEach(() => {
    state.rows = [listRow('zweb'), listRow('zapi'), listRow('zlone'), listRow('zpay', 'pay')]
    state.members = [both]
  })

  for (const [name, Screen] of Object.entries(BROWSER)) {
    it(`${name}: shows and counts the application's rows with no, one and two namespaces (F10)`, async () => {
      for (const [namespaces, count] of [['', 2], ['shop', 1], ['shop,pay', 2]] as const) {
        state.asked = []
        const ns = namespaces ? `&namespace=${namespaces}` : ''
        let m = await open(createElement(Screen), `/list?app=shop/a${ns}`)
        expect(m.text()).toContain('zweb')
        expect(m.text()).not.toContain('zapi')
        await m.click(all(m, 'app-picker')[0])
        await m.settle()
        const option = all(m, 'app-picker-option').find((n) => n.attributes?.['data-value'] === 'shop/a')!
        expect(option.textContent).toContain(`· ${count}`)
        expect(state.asked).toHaveLength(1)
        await m.unmount()
        m = await open(createElement(Screen), `/list?app=(none)${ns}`)
        expect(m.text()).toContain('zlone')
        expect(m.text()).not.toContain('zweb')
        await m.unmount()
      }
    })
  }

  it('Deployments: a pressed Refresh reads the applications once, with refresh=1 (F21)', async () => {
    const m = await open(createElement(Deployments), '/list?app=shop/a')
    state.asked = []
    state.listDelay = 500
    await m.click(m.findAll((n) => n.attributes?.title === 'Force refresh')[0])
    await wait(m, 2_000)
    expect(state.asked.map((a) => a.refresh)).toEqual([true])
  })

  it('Deployments: starts the choice over with another application (F9)', async () => {
    state.can = true
    await chooseThenPick(Deployments)
  })

  it('the others pass the application to the bulk choice and go back to the first page (F9)', () => {
    for (const name of Object.keys(BROWSER)) {
      const source = readFileSync(resolve(process.cwd(), `src/pages/workloads/${name}.tsx`), 'utf8')
      expect(source).toMatch(/setCurrentPage\(1\)\n {2}\}, \[[^\]]*appFilter\.app\]/)
    }
    for (const name of ['Deployments', 'StatefulSets', 'DaemonSets', 'Jobs']) {
      expect(readFileSync(resolve(process.cwd(), `src/pages/workloads/${name}.tsx`), 'utf8')).toMatch(/bulkScope\([^\n]*appFilter\.app\)/)
    }
  })
})

describe('the ten lists', () => {
  it('name kinds the server takes (F13)', () => {
    const go = readFileSync(resolve(process.cwd(), '../services/k8s-service-go/internal/k8s/app_members.go'), 'utf8')
    const server = [...go.matchAll(/^\t"(\w+)":\s+\{/gm)].map((m) => m[1])
    const used = ['Pods', 'Deployments', 'StatefulSets', 'DaemonSets', 'ReplicaSets', 'Jobs', 'CronJobs', 'HPAs', 'VPAs', 'PDBs']
      .map((page) => /useAppFilter\('(\w+)'/.exec(readFileSync(resolve(process.cwd(), `src/pages/workloads/${page}.tsx`), 'utf8'))?.[1])
    expect(used).toHaveLength(10)
    for (const resource of used) expect(server).toContain(resource)
  })
})
