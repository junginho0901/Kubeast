import i18next from 'i18next'
import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import type { PodListRow, PodPage, WorkloadListRow } from '@/services/api'
import { DEPLOYMENT_STATES, WORKLOAD_STATES, rowsInState } from '../workloads/stateCards'
import cases from './workload.cases.json'
import { WORKLOAD_SORT_KEYS, apiOrder, compareRows, compareWorkloads, createLimiter, failureOf, foldCompare, mergeRows, outcomeOf, parseClusters, type Outcome } from './resources'

// The rows of several clusters, merged in the server's order (k8s-service sortPodRows, foldCompare, apiOrder).

const pod = (namespace: string, name: string, over: Partial<PodListRow> = {}): PodListRow => ({
  namespace, name, status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'n1', pod_ip: '', created_at: '2026-12-26T00:00:00Z', health: 'ok', ...over,
})
const ok = (items: PodListRow[], total = items.length): Outcome => ({ kind: 'ok', page: { items, total, passive: true } as PodPage })
const names = (rows: Array<PodListRow & { cluster?: string }>) => rows.map((r) => `${r.cluster ?? ''}:${r.namespace}/${r.name}`)
const sorted = (rows: PodListRow[], sort: Parameters<typeof compareRows>[0], dir: 'asc' | 'desc' = 'asc') => [...rows].sort(compareRows(sort, dir)).map((r) => r.name)

describe('the server comparison', () => {
  it('compares letters without case, then exactly, shorter first', () => {
    expect(['b', 'a10', 'A2', 'a', 'A'].sort(foldCompare)).toEqual(['A', 'a', 'a10', 'A2', 'b'])
  })

  it('orders namespaces as the store key "namespace/name" does: a-b before a', () => {
    expect(apiOrder(pod('a-b', 'x'), pod('a', 'x'))).toBe(-1)
    expect(apiOrder(pod('a', 'x'), pod('a0', 'x'))).toBe(-1)
    // bytes: an upper-case name stands before a lower-case one
    expect(apiOrder(pod('a', 'B'), pod('a', 'a'))).toBe(-1)
  })

  it('sorts each column as sortPodRows does, ties in the API order whichever way', () => {
    const rows = [
      pod('n', 'c', { health: 'warn', restart_count: 2, ready: '0/2', status: 'pending', node_name: 'B', created_at: '2026-12-25T00:00:00Z' }),
      pod('n', 'b', { health: 'error', restart_count: 10, ready: '1/2', status: 'Error', node_name: 'a', created_at: '' }),
      pod('n', 'a', { health: 'ok', restart_count: 0, ready: '2/2', status: 'Running', node_name: 'c', created_at: '2026-12-26T12:00:00Z' }),
      pod('n', 'd', { health: 'error', restart_count: 10, ready: '0/0', status: 'error', node_name: 'a', created_at: '2026-12-26T00:00:00Z' }),
    ]
    expect(sorted(rows, 'health')).toEqual(['b', 'd', 'c', 'a'])
    // turned: the column, not the tie
    expect(sorted(rows, 'health', 'desc')).toEqual(['a', 'c', 'b', 'd'])
    expect(sorted(rows, 'restarts')).toEqual(['a', 'c', 'b', 'd'])
    expect(sorted(rows, 'restarts', 'desc')).toEqual(['b', 'd', 'c', 'a'])
    expect(sorted(rows, 'ready')).toEqual(['c', 'd', 'b', 'a'])
    expect(sorted(rows, 'status')).toEqual(['b', 'd', 'c', 'a'])
    expect(sorted(rows, 'node_name')).toEqual(['b', 'd', 'c', 'a'])
    // youngest first; a row with no creation time is age 0
    expect(sorted(rows, 'age')).toEqual(['b', 'a', 'd', 'c'])
    expect(sorted([pod('n', 'B'), pod('n', 'a')], 'name')).toEqual(['a', 'B'])
    // the times themselves, not their age by this computer's clock, which may be behind the cluster's
    const ahead = [pod('n', 'a', { created_at: '2999-01-01T00:00:00Z' }), pod('n', 'b', { created_at: '2999-01-02T00:00:00Z' })]
    expect(sorted(ahead, 'age')).toEqual(['b', 'a'])
  })
})

describe('mergeRows', () => {
  it('keeps pods of the same name in two clusters apart, problem pods first', () => {
    const merged = mergeRows([
      { id: 'a', outcome: ok([pod('n', 'web'), pod('n', 'z')]) },
      { id: 'b', outcome: ok([pod('n', 'web', { health: 'error' }), pod('n', 'y')]) },
      { id: 'c', outcome: { kind: 'failed', state: 'unreachable' } },
    ], 'health', 'asc')
    expect(names(merged.rows)).toEqual(['b:n/web', 'a:n/web', 'b:n/y', 'a:n/z'])
    expect(merged.truncated).toEqual([])
    expect(merged.boundary).toBe(4)
  })

  it('puts the line under the earliest last row of the clusters that sent only their first rows', () => {
    const merged = mergeRows([
      { id: 'a', outcome: ok([pod('n', 'a'), pod('n', 'c')], 900) },
      { id: 'b', outcome: ok([pod('n', 'b'), pod('n', 'd'), pod('n', 'e')]) },
      { id: 'c', outcome: ok([pod('n', 'aa'), pod('n', 'f')], 3) },
    ], 'name', 'asc')
    expect(names(merged.rows)).toEqual(['a:n/a', 'c:n/aa', 'b:n/b', 'a:n/c', 'b:n/d', 'b:n/e', 'c:n/f'])
    expect(merged.truncated).toEqual(['a', 'c'])
    // a's last row is n/c: everything through it is whole
    expect(merged.boundary).toBe(4)
  })
})

describe('the outcome of a cluster read', () => {
  const of = (status: number | undefined, data?: unknown, code?: string) => failureOf({ code, response: status ? { status, data } : undefined })

  it('tells each failure by status and code', () => {
    expect(of(403).state).toBe('forbidden')
    expect(of(422, { code: 'too_many_pods', max: 10000, about: 23000 })).toEqual({ kind: 'failed', state: 'tooMany', max: 10000, about: 23000 })
    expect(of(422, { code: 'other' }).state).toBe('failed')
    expect(of(503, { code: 'busy' }).state).toBe('busy')
    expect(of(503, {}).state).toBe('unreachable')
    expect(of(504).state).toBe('noAnswer')
    expect(of(undefined, undefined, 'ECONNABORTED').state).toBe('noAnswer')
    expect(of(undefined, undefined, 'ERR_NETWORK').state).toBe('failed')
    expect(of(429).state).toBe('rateLimited')
    expect(of(404, { detail: 'cluster not found' }).state).toBe('notFound')
    expect(of(404, { detail: 'not here' }).state).toBe('failed')
    expect(of(409).state).toBe('failed')
  })

  it('tells a cluster that refused the credentials from another 502', () => {
    expect(of(502, { code: 'cluster_credentials_refused', cluster: 'a' }).state).toBe('credentialsRefused')
    expect(of(502, {}).state).toBe('failed')
  })

  it('takes a 200 without passive for an older server, and only a 200', () => {
    expect(outcomeOf({ data: { items: [], total: 0 } as unknown as PodPage, error: null, isPending: false })).toEqual({ kind: 'update' })
    // a failed read over rows kept from before is the failure
    expect(outcomeOf({ data: { passive: true } as PodPage, error: { response: { status: 503, data: {} } }, isPending: false })).toMatchObject({ state: 'unreachable' })
  })

  it('reads the address: no empty name, no repeat, in its order', () => {
    expect(parseClusters(' b, a,,b ,c')).toEqual(['b', 'a', 'c'])
    expect(parseClusters(null)).toEqual([])
  })
})

describe('createLimiter', () => {
  it('runs at most its number at once and never starts a job whose signal ended in line', async () => {
    const run = createLimiter(2)
    const started: number[] = []
    const ends: Array<() => void> = []
    const stops = [0, 1, 2, 3].map(() => new AbortController())
    const jobs = stops.map((stop, i) => run(stop.signal, () => new Promise<number>((resolve) => { started.push(i); ends.push(() => resolve(i)) })).catch(() => 'left'))
    await Promise.resolve()
    expect(started).toEqual([0, 1])
    stops[2].abort()
    ends[0]()
    await new Promise((r) => setTimeout(r, 0))
    expect(started).toEqual([0, 1, 3])
    ends[1]()
    ends[2]()
    expect(await Promise.all(jobs)).toEqual([0, 1, 'left', 3])
  })
})

describe('the line for an address that names too many clusters', () => {
  it('reads as a sentence when the most is one', async () => {
    const inst = i18next.createInstance()
    await inst.init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
    const said = (count: number) => inst.t('fleet.resources.clipped', { total: 3, count })
    expect(said(1)).toBe('The address names 3 clusters. Only the first 1 is read.')
    expect(said(2)).toBe('The address names 3 clusters. Only the first 2 are read.')
    await inst.changeLanguage('ko')
    expect(said(1)).toBe('주소에 클러스터가 3개 있습니다. 앞 1개만 읽습니다.')
  })
})

// The cases k8s-service's tests run too (workloads_page_test.go): one rule for the state cards and one order.
describe('the workload rows as the server has them', () => {
  it('counts each row on the card the server says', () => {
    expect(cases.states.length).toBeGreaterThan(14)
    for (const c of cases.states) {
      const defs = c.kind === 'deployments' ? DEPLOYMENT_STATES : WORKLOAD_STATES
      const row = { status: c.status, replicas: c.desired, available_replicas: c.available }
      const on = defs.filter((d) => rowsInState([row], defs, d.id).length === 1).map((d) => d.id)
      expect({ note: c.note, on }).toEqual({ note: c.note, on: [c.state] })
    }
  })

  it('sorts every column as the server does', () => {
    expect(cases.sorts.length).toBe(2 * WORKLOAD_SORT_KEYS.length)
    for (const c of cases.sorts) {
      const got = [...(cases.rows as WorkloadListRow[])].sort(compareWorkloads(c.sort as (typeof WORKLOAD_SORT_KEYS)[number], c.dir as 'asc' | 'desc'))
      expect({ sort: c.sort, dir: c.dir, order: got.map((r) => `${r.namespace}/${r.name}`) }).toEqual({ sort: c.sort, dir: c.dir, order: c.want })
    }
  })

  it('takes a 404 of a path an older server does not have as that server, not the cluster', () => {
    const read = (detail: string) => ({ error: { response: { status: 404, data: { detail } } }, isPending: false })
    expect(outcomeOf(read('404 page not found'), true)).toEqual({ kind: 'update' })
    expect(outcomeOf(read('cluster not found'), true)).toMatchObject({ state: 'notFound' })
    expect(outcomeOf(read('404 page not found'))).toMatchObject({ state: 'failed' })
    expect(failureOf({ response: { status: 422, data: { code: 'too_many_objects', max: 5000 } } })).toMatchObject({ state: 'tooMany', max: 5000 })
  })
})
