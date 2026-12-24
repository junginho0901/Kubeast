import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { client } from '@/services/api/client'
import { queryApi, traceApi } from '../../api'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { ClusterFeatures, PrometheusStatus, StoreFeature } from '@/services/api/types'
import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import type { Query } from '../../model'
import QueryCards from './QueryCards'
import { sourceChoicesFor, sourceShown, sourceStanding, sourceToSave } from './sourceChoices'
import { panelRequests, requestKey, type PanelContext } from '../../queries'
import { panelOf, viewOf } from '../../explore/explorePanel'
import { addressRun, addressStartsRun } from '../../explore/exploreAddress'

// Which store of a signal a query reads, by the name it was registered under: the picker shows only where the cluster lists
// more than one, a pick of the default store is saved as no source, and the name goes on every read.

const C = 'c1'
const store = (name: string, over: Partial<StoreFeature> = {}): StoreFeature => ({ name, kind: 'prometheus', default: false, shared: false, nodeGraph: false, ...over })
const MAIN = store('default', { default: true })
const OTHER = store('long-term', { displayName: 'Long term' })
const up: PrometheusStatus = { available: true }
const sources = (stores: StoreFeature[] | undefined, over: Partial<ClusterFeatures> = {}, prom: PrometheusStatus | null = up) => {
  const input: ObsInput = {
    cluster: C, permissionsReady: true, can: () => true, prometheus: prom ?? undefined,
    features: { prometheus: { enabled: true, ...(stores ? { stores } : {}) }, ...over },
  }
  return obsSourcesOf(input)
}

describe('the choices of a store', () => {
  it('are none while the cluster lists one store, none, or has not answered', () => {
    expect(sourceChoicesFor(sources([MAIN]), 'prometheus')).toEqual([])
    expect(sourceChoicesFor(sources(undefined), 'prometheus')).toEqual([])
    expect(sourceChoicesFor(sources([MAIN, OTHER], {}, null), 'prometheus')).toEqual([])
    expect(sourceChoicesFor(sources([MAIN, OTHER], {}, { available: false, source: 'none' }), 'prometheus')).toEqual([])
  })

  it('are the listed stores of its signal when there is more than one, and none for a store of no signal', () => {
    expect(sourceChoicesFor(sources([MAIN, OTHER]), 'prometheus')).toEqual([MAIN, OTHER])
    expect(sourceChoicesFor(sources([MAIN, OTHER]), undefined)).toEqual([MAIN, OTHER])
    expect(sourceChoicesFor(sources([MAIN, OTHER]), 'alertmanager')).toEqual([])
  })

  it('keep a name the query holds that the cluster no longer lists, even beside a single store', () => {
    const held = sourceChoicesFor(sources([MAIN]), 'prometheus', 'gone')
    expect(held.map((c) => c.name)).toEqual(['default', 'gone'])
    expect(sourceChoicesFor(sources([MAIN, OTHER]), 'prometheus', 'long-term')).toEqual([MAIN, OTHER])
  })

  it('save the default store as no source and another by its name', () => {
    const list = [MAIN, OTHER]
    expect(sourceToSave(list, 'default')).toBeUndefined()
    expect(sourceToSave(list, '')).toBeUndefined()
    expect(sourceToSave(list, 'long-term')).toBe('long-term')
    expect(sourceShown(list, undefined)).toBe('default')
    expect(sourceShown(list, 'long-term')).toBe('long-term')
  })

  it('say whether a name can be read here: none, waiting, missing or there', () => {
    expect(sourceStanding(sources([MAIN, OTHER]), 'prometheus', undefined)).toBe('ok')
    expect(sourceStanding(sources([MAIN, OTHER]), 'prometheus', 'long-term')).toBe('ok')
    expect(sourceStanding(sources([MAIN, OTHER]), 'prometheus', 'nope')).toBe('missing')
    expect(sourceStanding(sources([MAIN, OTHER], {}, null), 'prometheus', 'long-term')).toBe('wait')
    expect(sourceStanding(sources([MAIN, OTHER], {}, { available: false, source: 'none' }), 'prometheus', 'long-term')).toBe('missing')
    expect(sourceStanding(sources(undefined), 'prometheus', 'long-term')).toBe('missing')
  })
})

type El = { type: unknown; key: string | null; props: Record<string, unknown> }
const A: Query = { refId: 'A', store: 'prometheus', expr: 'up' }
let onChange = vi.fn()
const pickersOf = (queries: Query[], s: ReturnType<typeof sources>) => {
  const tree = fakeRender(() => QueryCards({
    queries, cluster: C, logStore: 'loki', sources: s, source: {} as never, completion: {} as never, modes: {}, stale: false, problem: () => undefined,
    onChange, onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn(),
  }))
  return elementsOf(tree, (p) => p.testId === 'panel-query-source') as El[]
}
beforeEach(() => { onChange = vi.fn() })
afterEach(() => fakeUnmount())

describe('the query card', () => {
  it('draws no picker with one store, a picker with several, and saves a pick', () => {
    expect(pickersOf([A], sources([MAIN]))).toHaveLength(0)
    expect(pickersOf([A], sources(undefined))).toHaveLength(0)
    const [picker] = pickersOf([A], sources([MAIN, OTHER]))
    expect(picker.props.value).toBe('default')
    expect((picker.props.options as { value: string; label: string }[]).map((o) => [o.value, o.label])).toEqual([['default', 'default'], ['long-term', 'Long term']])
    ;(picker.props.onChange as (v: string) => void)('long-term')
    expect(onChange).toHaveBeenLastCalledWith([{ ...A, source: 'long-term' }])
    ;(picker.props.onChange as (v: string) => void)('default')
    expect(onChange).toHaveBeenLastCalledWith([{ ...A, source: undefined }])
  })

  it('shows the held name and drops the source when the store is changed', () => {
    const [picker] = pickersOf([{ ...A, source: 'long-term' }], sources([MAIN, OTHER]))
    expect(picker.props.value).toBe('long-term')
    const [storePick] = elementsOf(fakeRender(() => QueryCards({
      queries: [{ ...A, source: 'long-term' }], cluster: C, logStore: 'loki', sources: sources([MAIN, OTHER]), source: {} as never, completion: {} as never, modes: {}, stale: false, problem: () => undefined,
      onChange, onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn(),
    })), (p) => p.testId === 'panel-query-store') as El[]
    ;(storePick.props.onChange as (v: string) => void)('prometheus')
    expect(onChange.mock.calls[0][0][0].source).toBeUndefined()
  })
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const ctx: PanelContext = { cluster: C, fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [], fromMs: FROM, toMs: TO }, utcOffsetSec: 0 }

describe('the reads of a query with a source', () => {
  it('carry its name and a key of their own, and none when there is no source', () => {
    const plain = panelRequests({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }] }, ctx)[0]
    const named = panelRequests({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'up', source: 'long-term' }] }, ctx)[0]
    expect('source' in plain).toBe(false)
    expect(named).toMatchObject({ kind: 'prometheus', source: 'long-term' })
    expect(requestKey(named)).not.toEqual(requestKey(plain))
  })

  it('carry it for every store of the signals', () => {
    const logs = panelRequests({ kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}', source: 'archive' }] }, ctx)[0]
    const search = panelRequests({ kind: 'table', queries: [{ refId: 'A', store: 'tempo', expr: '{}', source: 'eu' }] }, ctx)[0]
    expect(logs).toMatchObject({ kind: 'logs', source: 'archive' })
    expect(search).toMatchObject({ kind: 'traceSearch', source: 'eu' })
  })
})

describe('Explore with a source', () => {
  it('puts the name in the panel it draws and in the run it keys, and nothing when there is none', () => {
    expect(panelOf({ store: 'prometheus', expr: 'up', kind: 'timeseries' }, '').queries?.[0]).toEqual({ refId: 'A', store: 'prometheus', expr: 'up' })
    expect(panelOf({ store: 'prometheus', source: 'long-term', expr: 'up', kind: 'timeseries' }, '').queries?.[0]).toEqual({ refId: 'A', store: 'prometheus', source: 'long-term', expr: 'up' })
    const run = { store: 'prometheus' as const, cluster: C, expr: 'up', from: 'now-1h', to: 'now' }
    expect(viewOf(run)).toBe(JSON.stringify(['prometheus', C, 'up', 'now-1h', 'now']))
    expect(viewOf({ ...run, source: 'long-term' })).not.toBe(viewOf(run))
  })

  it('reads the name from the address, and a changed name is a new run', () => {
    const defaults = { from: 'now-1h', to: 'now' }
    const of = (q: string) => addressRun(new URLSearchParams(q), defaults, () => 'prometheus')
    const plain = of('expr=up')
    const named = of('expr=up&source=long-term')
    expect(plain && 'source' in plain).toBe(false)
    expect(named?.source).toBe('long-term')
    expect(addressStartsRun(named, null, C, plain)).toBe(true)
    expect(addressStartsRun(plain, null, C, plain)).toBe(false)
    expect(addressStartsRun(named, null, C, named)).toBe(false)
  })
})

describe('the routes of the query pool', () => {
  const adapter = client.defaults.adapter
  afterEach(() => { client.defaults.adapter = adapter })
  const sent: Record<string, unknown>[] = []
  beforeEach(() => {
    sent.length = 0
    client.defaults.adapter = async (config) => {
      sent.push({ ...(config.params as Record<string, unknown>) })
      return { data: { available: true, results: [] }, status: 200, statusText: 'OK', headers: {}, config }
    }
  })

  it('are sent the store name as source only when there is one', async () => {
    await queryApi.range(C, 'up', 1, 2, 15)
    await queryApi.range(C, 'up', 1, 2, 15, undefined, undefined, 'long-term')
    await queryApi.instant(C, 'up', 2, undefined, undefined, 'long-term')
    await queryApi.exemplars(C, 'up', 1, 2, 15, undefined, 'long-term')
    await queryApi.logql(C, '{a="b"}', 's', 'e', 10, undefined, undefined, undefined, undefined, 'archive')
    await traceApi.search(C, '{}', { start: 's', end: 'e', limit: 5, spss: 3 }, undefined, undefined, undefined, undefined, 'eu')
    expect(sent.map((p) => p.source)).toEqual([undefined, 'long-term', 'long-term', 'long-term', 'archive', 'eu'])
  })
})
