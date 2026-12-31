import { afterEach, describe, expect, it, vi } from 'vitest'

// Fleet's Resources tab: each chosen cluster is read on its own, three at a time, and what one of them could not give
// is said in its cell while the others' rows stand in the one table.

// these tests run on the real clock: a busy machine must not end one early, which leaves its act() open and fails the rest
vi.setConfig({ testTimeout: 30_000 })

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => String(o?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n])) }),
}))
const chosen: string[] = []
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'b', setCurrentCluster: (id: string) => chosen.push(id) }) }))
const told: Array<{ source: string; data?: Record<string, unknown> }> = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (c: (typeof told)[number] | null) => { if (c) told.push(c) } }))
let features: Record<string, unknown> = {}
let featuresFetched = true
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: features, isFetched: featuresFetched, isPlaceholderData: false }) }))
let clusterListFails = false
let perPage = 1000
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: perPage, fit: false }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import type { VisibleDataLayer } from '@/components/PageContext'
import { enforceTokenBudget } from '@/utils/aiContext/tokenBudget'
import { createElement } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { act } from 'react'
import { BADGE_CLASS } from '@/components/ui/badgeTone'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { CanceledError } from 'axios'
import { client, FORBIDDEN_EVENT, LIST_STATUS_EVENT } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import Fleet from '../Fleet'

type Sent = { url: string; params: Record<string, unknown>; signal?: AbortSignal; timeout?: number; at: number }
const sent: Sent[] = []
type Answer = (params: Record<string, unknown>, signal: AbortSignal) => unknown
let answers: Record<string, Answer> = {}
const pod = (name: string, over: Record<string, unknown> = {}) => ({ namespace: 'n', name, status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'node-1', pod_ip: '', created_at: '2026-12-26T00:00:00Z', health: 'ok', ...over })
const page = (items: unknown[], over: Record<string, unknown> = {}) => ({ items, total: items.length, passive: true, ...over })
const fail = (status: number, data: unknown = {}, headers: Record<string, string> = {}) => () => {
  throw Object.assign(new Error(String(status)), { response: { status, data, headers } })
}
const timedOut = () => { throw Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }) }
const never: Answer = (_, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new CanceledError())))

client.defaults.adapter = async (config) => {
  const params = { ...(config.params as Record<string, unknown>) }
  sent.push({ url: String(config.url), params, signal: config.signal as AbortSignal, timeout: config.timeout, at: Date.now() })
  if (config.url === '/clusters' && clusterListFails) throw Object.assign(new Error('503'), { response: { status: 503, data: { detail: 'database is down' }, headers: {} } })
  if (!/^\/cluster\/(pods|deployments|statefulsets|daemonsets)\/page$/.test(String(config.url))) throw new Error(`not stood in for: ${config.url}`)
  const data = await answers[String(params.cluster)](params, config.signal as AbortSignal)
  return { data, status: 200, statusText: 'OK', headers: {}, config }
}

// the events of the banner and the list status of the selected cluster
const noticed: string[] = []
for (const e of [FORBIDDEN_EVENT, LIST_STATUS_EVENT]) window.addEventListener(e, () => noticed.push(e))
let at = ''
let go: (to: string) => void = () => {}
function Where() {
  const { pathname, search } = useLocation()
  go = useNavigate()
  at = pathname + search
  return null
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  sent.length = 0
  chosen.length = 0
  told.length = 0
  noticed.length = 0
  features = {}
  featuresFetched = true
  clusterListFails = false
  perPage = 1000
})

let client_: QueryClient
const listed = (ids: string[], health: Record<string, string> = {}) => ids.map((id) => ({ id, display_name: `name-${id}`, health_status: health[id] ?? 'healthy' }))
// the list the sidebar reads again every minute, as it comes back after a health check
const healthBecomes = async (ids: string[], health: Record<string, string>) => {
  await act(async () => { client_.setQueryData(['clusters-accessible'], listed(ids, health)) })
  await mounted!.settle()
}

async function open(ids: string[], address = '/fleet?tab=resources') {
  setCurrentClusterRef('b')
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client_ = queries
  if (!clusterListFails) queries.setQueryData(['clusters-accessible'], listed(ids))
  mounted = await mount(createElement(MemoryRouter, { initialEntries: [address] }, createElement(QueryClientProvider, { client: queries }, createElement(Fleet)), createElement(Where)))
  await mounted.settle()
  return mounted
}
const text = (testId: string) => mounted!.find(testId)?.textContent ?? null
const cell = (id: string) => text(`fleet-cell-${id}`)
const rows = () => mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-pod-row').map((r) => r.childNodes.slice(0, 3).map((c) => c.textContent).join('/'))
const query = () => new URLSearchParams(at.split('?')[1])
const params = () => sent.map((s) => s.params)
const pods = () => sent.filter((s) => s.url === '/cluster/pods/page')
const enter = async (testId: string) => {
  const box = mounted!.find(testId)!
  await act(async () => { (mounted!.props(box).onKeyDown as (e: unknown) => void)({ key: 'Enter', nativeEvent: {}, keyCode: 13 }) })
  await mounted!.settle()
}
const type = async (testId: string, value: string) => {
  await mounted!.change(mounted!.find(testId)!, value)
  await mounted!.settle()
}
const pager = (name: 'common.prev' | 'common.next') =>
  mounted!.findAll((n) => n.attributes?.['aria-label'] === name || n.attributes?.['aria-label'] === (name === 'common.next' ? 'Next' : 'Previous'))[0]
const refresh = async () => {
  await mounted!.click(mounted!.findAll((n) => n.nodeName === 'BUTTON' && n.textContent === 'Refresh')[0])
  await mounted!.settle()
}
const wait = async (ms: number) => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)) })
  await mounted!.settle()
}
// short waits in turn, so each one's renders are drawn before the next look; the expects after it say what did not come
const until = async (done: () => boolean) => {
  for (const end = Date.now() + 20_000; !done() && Date.now() < end;) await wait(50)
}

describe('Fleet Resources', () => {
  it('reads each cluster by itself and draws one table, problem pods first', async () => {
    answers = { a: () => page([pod('web'), pod('zed')]), b: () => page([pod('web', { health: 'error', status: 'CrashLoopBackOff' })]) }
    await open(['b', 'a'])
    expect(rows()).toEqual(['name-b/n/web', 'name-a/n/web', 'name-a/n/zed'])
    expect(cell('a')).toBe('name-a2')
    expect(params()).toEqual([
      { cluster: 'a', passive: 1, offset: 0, limit: 500, sort: 'health' },
      { cluster: 'b', passive: 1, offset: 0, limit: 500, sort: 'health' },
    ])
    expect(sent.map((s) => s.timeout)).toEqual([12000, 12000])
    expect(query().get('clusters')).toBe('a,b')
    expect(mounted!.find('fleet-missing')).toBeNull()
    expect(mounted!.find('fleet-order-line')).toBeNull()
  })

  it('keeps the other rows and says in each cell why a cluster is not there, without the banner of the selected one', async () => {
    answers = {
      a: () => page([pod('web')]),
      b: fail(403),
      c: fail(503),
      d: fail(504),
      e: fail(429),
      f: fail(422, { code: 'too_many_pods', max: 10000, about: 23000 }),
      g: fail(422, { code: 'too_many_pods', max: 10000 }),
      h: fail(404, { detail: 'cluster not found' }),
      i: timedOut,
      j: () => ({ items: [pod('old')], total: 1 }),
    }
    await open(Object.keys(answers))
    expect(rows()).toEqual(['name-a/n/web'])
    expect(['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) => cell(id)!.slice(6))).toEqual([
      'Permission needed', 'Unreachable', 'No answer', 'Rate limited',
      'Too many pods (about 23,000). Choose a namespace.', 'Too many pods (more than 10,000). Choose a namespace.',
      'Cluster not found', 'No answer', 'Update needed',
    ])
    expect(text('fleet-missing')).toBe('9 of 10 clusters are not in this table')
    expect(noticed).toEqual([])
  })

  it('says a cluster refused the credentials, asks it once and again on Refresh', async () => {
    answers = { a: () => page([pod('web')]), b: fail(502, { code: 'cluster_credentials_refused', cluster: 'b' }) }
    await open(['a', 'b'])
    await wait(100)
    expect(cell('b')).toBe('name-bCredentials refused')
    // in words on the screen, not only on hover
    // the stand-in t has no plural forms: i18n/plural.test.ts holds the singular
    expect(text('fleet-refused')).toBe("Clusters name-b refused Kubeast's credentials. An administrator has to replace their kubeconfigs or tokens (Admin → Clusters).")
    expect(sent.filter((s) => s.params.cluster === 'b')).toHaveLength(1)
    answers.b = () => page([pod('db')])
    await refresh()
    await until(() => cell('b') === 'name-b1')
    expect(cell('b')).toBe('name-b1')
    expect(mounted!.find('fleet-refused')).toBeNull()
  })

  it('names the clusters that refused the credentials in one line, and drops each as it is taken off or answers', async () => {
    const refused = (id: string) => fail(502, { code: 'cluster_credentials_refused', cluster: id })
    answers = { a: () => page([pod('web')]), b: refused('b'), c: refused('c') }
    await open(['a', 'b', 'c'])
    await wait(100)
    const lines = () => mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-refused').map((n) => n.textContent)
    expect(lines()).toHaveLength(1)
    expect(lines()[0]).toContain('Clusters name-b, name-c refused')
    await mounted!.click(mounted!.find('fleet-cluster-choice'))
    await act(async () => { (mounted!.props(mounted!.find('fleet-cluster-box-b')!).onChange as (e: unknown) => void)({ target: { checked: false } }) })
    await mounted!.settle()
    expect(lines()[0]).toContain('Clusters name-c refused')
    answers.c = () => page([pod('db')])
    await refresh()
    await until(() => cell('c') === 'name-c1')
    expect(mounted!.find('fleet-refused')).toBeNull()
  })

  it('names five of the refused clusters and counts the rest', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    answers = Object.fromEntries(ids.map((id) => [id, fail(502, { code: 'cluster_credentials_refused', cluster: id })]))
    await open(ids)
    await until(() => text('fleet-refused')?.includes('2 more') ?? false)
    expect(text('fleet-refused')).toContain('Clusters name-a, name-b, name-c, name-d, name-e and 2 more refused')
  })

  it.each([
    [5, 'Clusters name-a, name-b, name-c, name-d, name-e refused'],
    [6, 'Clusters name-a, name-b, name-c, name-d, name-e and 1 more refused'],
  ])('names the refused clusters when %i were refused', async (count, line) => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, count)
    answers = Object.fromEntries(ids.map((id) => [id, fail(502, { code: 'cluster_credentials_refused', cluster: id })]))
    await open(ids)
    await until(() => text('fleet-refused')?.includes(line) ?? false)
    expect(text('fleet-refused')).toContain(line)
  })

  it('does not say there is nothing while a cluster was not read', async () => {
    answers = { a: () => page([]), b: fail(503) }
    await open(['a', 'b'])
    expect(text('fleet-empty')).toBe('No rows. Some clusters were unreachable at the last check or not read in full, so there may be pods.')
  })

  it('says nothing was found, and that the namespace name is not checked', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'], '/fleet?tab=resources&namespace=nope')
    expect(text('fleet-empty')).toBe('No results found.The namespace name is not checked.')
  })

  it('counts a grant limited to namespaces, and does not claim the refused ones are empty', async () => {
    answers = {
      a: () => page([], { namespaces_read: 3 }),
      b: () => page([], { namespaces_read: 1, namespaces_refused: ['x', 'y'] }),
    }
    await open(['a', 'b'])
    expect(cell('a')).toBe('name-a0 in 3 namespaces')
    expect(cell('b')).toBe('name-b0 in 1 namespaces, 2 namespaces not read')
    expect(text('fleet-empty')).toBe('No rows. Some clusters were unreachable at the last check or not read in full, so there may be pods.')
    expect(mounted!.find('fleet-missing')).toBeNull()
  })

  it('draws the line where a cluster that sent its first rows stops, on the page it falls on', async () => {
    perPage = 2
    answers = { a: () => page([pod('a'), pod('c')], { total: 3214 }), b: () => page([pod('b'), pod('d')]) }
    await open(['a', 'b'], '/fleet?tab=resources&sort=name&namespace=n')
    expect(cell('a')).toBe('name-a2 of 3,214Open in Pods')
    expect(mounted!.find('fleet-order-line')).toBeNull()
    const next = mounted!.findAll((n) => n.attributes?.['aria-label'] === 'common.prev' || n.attributes?.['aria-label'] === 'Previous' || n.attributes?.['aria-label'] === 'common.next' || n.attributes?.['aria-label'] === 'Next')[1]
    await mounted!.click(next)
    expect(rows()).toEqual(['name-a/n/c', 'name-b/n/d'])
    const body = mounted!.find('fleet-order-line')!.parentNode!
    expect(body.childNodes.slice(0, 3).map((r) => r.textContent.slice(0, 16))).toEqual(['name-anc1/1Runni', 'Below this line,', 'name-bnd1/1Runni'])
    expect(text('fleet-order-line')).toBe('Below this line, rows from name-a are missing')
    const link = mounted!.findAll((n) => n.textContent === 'Open in Pods' && !!n.attributes.href)[0]
    expect(link.attributes.href).toBe('/workloads/pods?cluster=a&namespace=n')
  })

  it('asks three clusters at once and leaves the rest in line', async () => {
    answers = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, never]))
    await open(['a', 'b', 'c', 'd', 'e'])
    expect(sent.map((s) => s.params.cluster)).toEqual(['a', 'b', 'c'])
    expect(cell('e')).toBe('name-eLoading…')
  })

  it('cancels the reads before and asks every cluster again when a condition changes', async () => {
    answers = Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, never]))
    await open(['a', 'b', 'c', 'd'])
    const before = [...sent]
    const box = mounted!.find('fleet-search')!
    await mounted!.change(box, 'web')
    // nothing is sent while the words are typed
    expect(sent).toHaveLength(3)
    await act(async () => { (mounted!.props(box).onKeyDown as (e: unknown) => void)({ key: 'Enter', nativeEvent: {}, keyCode: 13 }) })
    await mounted!.settle()
    expect(before.map((s) => s.signal!.aborted)).toEqual([true, true, true])
    expect(sent.slice(3).map((s) => [s.params.cluster, s.params.q])).toEqual([['a', 'web'], ['b', 'web'], ['c', 'web']])
    expect(query().get('q')).toBe('web')
  })

  it('has the server filter and sort by what the address says', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'], '/fleet?tab=resources&state=error&sort=restarts&dir=desc&q=x&namespace=kube-system')
    expect(params()[0]).toEqual({ cluster: 'a', passive: 1, offset: 0, limit: 500, sort: 'restarts', dir: 'desc', state: 'error', q: 'x', namespace: 'kube-system' })
  })

  const busy = (after: string) => fail(503, { code: 'busy' }, { 'retry-after': after })
  const asks = () => sent.filter((s) => s.params.cluster === 'a').length

  it('shows Busy and asks again only after Retry-After', async () => {
    let n = 0
    // the second answer asks for a long wait, so no third try comes however slow the machine
    answers = { a: () => busy(++n === 1 ? '1' : '60')(), b: () => page([]) }
    await open(['a', 'b'])
    expect(cell('a')).toBe('name-aBusy')
    await until(() => asks() >= 2)
    expect(cell('a')).toBe('name-aBusy')
    expect(asks()).toBe(2)
    const [first, second] = sent.filter((s) => s.params.cluster === 'a')
    // a timer may fire a few ms early
    expect(second.at - first.at).toBeGreaterThanOrEqual(990)
  })

  it.each([3, 4])('takes the rows that come at try %i', async (at) => {
    let n = 0
    answers = { a: () => (++n < at ? busy('0')() : page([pod('web')])) }
    await open(['a'])
    await wait(100)
    expect(rows()).toEqual(['name-a/n/web'])
    expect(cell('a')).toBe('name-a1')
    expect(asks()).toBe(at)
  })

  it('gives up after the fourth busy answer and says what to do', async () => {
    answers = { a: busy('0'), b: () => page([]) }
    await open(['a', 'b'])
    await wait(100)
    expect(cell('a')).toBe('name-aBusy, press Refresh to read it again')
    expect(asks()).toBe(4)
    expect(text('fleet-missing')).toBe('1 of 2 clusters are not in this table')
  })

  it('says only Busy while a cluster that gave up with rows is read again', async () => {
    answers = { a: () => page([pod('web')]) }
    await open(['a'])
    answers = { a: busy('0') }
    await refresh()
    await wait(100)
    expect(cell('a')).toBe('name-aBusy, press Refresh to read it again')
    // the press also reads the cluster list, which ends later here: until then the button takes no press
    await until(() => mounted!.findAll((n) => n.nodeName === 'BUTTON' && n.textContent === 'Refresh' && !n.attributes['aria-busy']).length > 0)
    const before = asks()
    answers = { a: busy('60') }
    await refresh()
    expect(asks()).toBe(before + 1)
    expect(cell('a')).toBe('name-aBusy')
  })

  it('keeps no place in line while busy clusters wait', async () => {
    answers = { a: busy('60'), b: busy('60'), c: busy('60'), d: () => page([pod('web')]) }
    await open(['a', 'b', 'c', 'd'])
    expect(rows()).toEqual(['name-d/n/web'])
    expect(pods()).toHaveLength(4)
  })

  it('asks a failure that is not busy once', async () => {
    answers = { a: fail(503, {}, { 'retry-after': '0' }), b: fail(422, { code: 'too_many_pods', max: 10 }), c: fail(403), d: fail(504) }
    await open(['a', 'b', 'c', 'd'])
    await wait(100)
    expect(sent).toHaveLength(4)
  })

  it('sends no further try once the tab is left', async () => {
    answers = { a: busy('1') }
    await open(['a'])
    await act(async () => { go('/fleet') })
    // on a slow machine a try may have gone before the tab was left
    const asked = pods().length
    await wait(1300)
    expect(pods()).toHaveLength(asked)
  })

  it('drops the tries of the condition before when the condition changes', async () => {
    // busy only without the words, so the tries before Enter may be any number
    answers = { a: (p) => (p.q ? page([]) : busy('1')()) }
    await open(['a'])
    await type('fleet-search', 'web')
    await enter('fleet-search')
    await wait(1300)
    const asked = pods().map((s) => s.params.q)
    // nothing of the condition before comes after the new one
    expect(asked.slice(asked.indexOf('web'))).toEqual(['web'])
  })

  it('reads only the first ten an address names, and says so', async () => {
    const ids = Array.from({ length: 11 }, (_, i) => `k${i}`)
    answers = Object.fromEntries(ids.map((id) => [id, () => page([])]))
    await open(ids, `/fleet?tab=resources&clusters=${ids.join(',')}`)
    expect(sent.map((s) => s.params.cluster)).toEqual(ids.slice(0, 10))
    expect(text('fleet-clipped')).toBe('The address names 11 clusters. Only the first 10 are read.')
    expect(query().get('clusters')).toBe(ids.join(','))
  })

  it('takes the most clusters from the server, the selected one first among them', async () => {
    features = { multiCluster: { maxClustersPerPanel: 2 } }
    answers = { a: () => page([]), b: () => page([]), c: () => page([]) }
    await open(['c', 'a', 'b'])
    expect(query().get('clusters')).toBe('a,b')
    expect(sent).toHaveLength(2)
  })

  it('asks a cluster the person does not see all the same and shows what the server says', async () => {
    answers = { a: () => page([]), gone: fail(404, { detail: 'cluster not found' }) }
    await open(['a'], '/fleet?tab=resources&clusters=a,gone')
    expect(cell('gone')).toBe('goneCluster not found')
  })

  it('takes a cluster off and puts it back through the choice', async () => {
    answers = { a: () => page([pod('one')]), b: () => page([pod('two')]) }
    await open(['a', 'b'])
    await mounted!.click(mounted!.find('fleet-cluster-choice'))
    const box = () => mounted!.find('fleet-cluster-box-a')!
    await act(async () => { (mounted!.props(box()).onChange as (e: unknown) => void)({ target: { checked: false } }) })
    await mounted!.settle()
    expect(query().get('clusters')).toBe('b')
    expect(rows()).toEqual(['name-b/n/two'])
    // the last one stays
    expect(mounted!.props(mounted!.find('fleet-cluster-box-b')).disabled).toBe(true)
  })

  it('links a pod to its own cluster, and switches this tab only for a plain press', async () => {
    answers = { a: () => page([pod('web')]), b: () => page([pod('web')]) }
    await open(['a', 'b'])
    const links = mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-pod-link')
    expect(links.map((n) => n.attributes.href)).toEqual([
      '/workloads/pods?cluster=a&detail=Pod%2Fn%2Fweb', '/workloads/pods?cluster=b&detail=Pod%2Fn%2Fweb',
    ])
    const press = async (keys: Record<string, unknown>) => {
      const onClick = mounted!.props(links[0]).onClick as (e: unknown) => void
      await act(async () => { onClick({ button: 0, defaultPrevented: false, preventDefault() {}, ...keys }) })
    }
    await press({ metaKey: true })
    expect(chosen).toEqual([])
    expect(at.startsWith('/fleet')).toBe(true)
    await press({})
    expect(chosen).toEqual(['a'])
    expect(at).toBe('/workloads/pods?cluster=a&detail=Pod%2Fn%2Fweb')
  })

  it('sends an emptied box at once', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'], '/fleet?tab=resources&namespace=n&q=web')
    await type('fleet-search', '')
    expect(query().get('q')).toBeNull()
    expect(sent.at(-1)!.params).toEqual({ cluster: 'b', passive: 1, offset: 0, limit: 500, sort: 'health', namespace: 'n' })
    await type('fleet-namespace', '')
    expect(query().get('namespace')).toBeNull()
    expect(sent).toHaveLength(6)
    expect(sent.at(-1)!.params).toEqual({ cluster: 'b', passive: 1, offset: 0, limit: 500, sort: 'health' })
  })

  it('takes the words in both boxes along when another condition changes or Refresh is pressed', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'])
    await type('fleet-namespace', ' shop ')
    await type('fleet-search', 'web')
    expect(sent).toHaveLength(2)
    await enter('fleet-search')
    expect(sent.slice(2).map((s) => [s.params.namespace, s.params.q])).toEqual([['shop', 'web'], ['shop', 'web']])
    await type('fleet-search', 'api')
    await refresh()
    expect(query().get('q')).toBe('api')
    // once each, for the words now on screen (Refresh reads the list of clusters too)
    expect(pods().slice(4).map((s) => [s.params.cluster, s.params.q])).toEqual([['a', 'api'], ['b', 'api']])
    await type('fleet-search', 'db')
    await mounted!.click(mounted!.findAll((n) => n.attributes?.['data-col'] === 'name')[0])
    await mounted!.settle()
    expect(pods().slice(6).map((s) => [s.params.sort, s.params.q])).toEqual([['name', 'db'], ['name', 'db']])
  })

  // the address changes in a transition: what is typed before it is drawn must stay in the box
  const boxValue = (testId: string) => mounted!.props(mounted!.find(testId)!).value
  const on = (testId: string) => mounted!.props(mounted!.find(testId)!) as { onChange: (e: unknown) => void; onKeyDown: (e: unknown) => void }

  it('keeps what is typed right after Enter, before the address has changed', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'])
    await type('fleet-search', 'web')
    await type('fleet-namespace', 'shop')
    await act(async () => {
      on('fleet-search').onKeyDown({ key: 'Enter', nativeEvent: {}, keyCode: 13 })
      on('fleet-search').onChange({ target: { value: 'webs' } })
      on('fleet-namespace').onChange({ target: { value: 'shops' } })
    })
    await mounted!.settle()
    expect([query().get('q'), query().get('namespace')]).toEqual(['web', 'shop'])
    expect([boxValue('fleet-search'), boxValue('fleet-namespace')]).toEqual(['webs', 'shops'])
  })

  it('keeps what is typed right after a box is emptied', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'], '/fleet?tab=resources&q=web')
    await act(async () => {
      on('fleet-search').onChange({ target: { value: '' } })
      on('fleet-search').onChange({ target: { value: 'd' } })
    })
    await mounted!.settle()
    expect(query().get('q')).toBeNull()
    expect(boxValue('fleet-search')).toBe('d')
  })

  it('has the boxes follow an address that changed by itself, over words not sent', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'], '/fleet?tab=resources&q=web')
    await enter('fleet-search')
    await type('fleet-search', 'typed')
    await type('fleet-namespace', 'typed')
    await act(async () => { go('/fleet?tab=resources&q=api&namespace=shop') })
    await mounted!.settle()
    expect([boxValue('fleet-search'), boxValue('fleet-namespace')]).toEqual(['api', 'shop'])
    await act(async () => { go(-1 as unknown as string) })
    await mounted!.settle()
    expect([boxValue('fleet-search'), boxValue('fleet-namespace')]).toEqual(['web', ''])
  })

  it('keeps the line at the top of every page after the one it falls on', async () => {
    perPage = 2
    answers = { a: () => page([pod('a'), pod('c')], { total: 3214 }), b: () => page(['b', 'd', 'e', 'f', 'g'].map((n) => pod(n))) }
    await open(['a', 'b'], '/fleet?tab=resources&sort=name')
    await mounted!.click(pager('common.next'))
    await mounted!.click(pager('common.next'))
    expect(rows()).toEqual(['name-b/n/e', 'name-b/n/f'])
    const body = mounted!.find('fleet-order-line')!.parentNode!
    expect(body.childNodes.slice(0, 2).map((r) => r.textContent.slice(0, 16))).toEqual(['Below this line,', 'name-bne1/1Runni'])
  })

  it('says the cluster list could not be read, not that it is loading or empty', async () => {
    clusterListFails = true
    await open([])
    // the list is tried once more
    await wait(1500)
    expect(text('table-load-error')).toContain('Could not read the list: ')
    // the chat is told which list failed: the clusters, not resources of one
    expect(told.at(-1)?.data).toMatchObject({ notice: 'list_failed', list: 'clusters', counts: expect.stringContaining('a count of clusters told') })
    expect(mounted!.find('fleet-empty')).toBeNull()
    expect(mounted!.text()).not.toContain('Loading…')
    expect(mounted!.text()).not.toContain('No items.')
    expect(mounted!.find('fleet-cluster-choice')).toBeNull()
  })

  it('does not say there is nothing while a cluster was not chosen', async () => {
    answers = { a: () => page([]) }
    await open(['a', 'b'], '/fleet?tab=resources&clusters=a')
    expect(text('fleet-cluster-choice')).toBe('1 of 2 clusters chosen')
    expect(text('fleet-empty')).toBe('No rows in the chosen clusters. The other clusters were not read.')
  })

  it('lists a cluster of the address that the person does not see, to take it off', async () => {
    answers = { a: () => page([]), gone: fail(404, { detail: 'cluster not found' }) }
    await open(['a'], '/fleet?tab=resources&clusters=a,gone')
    expect(query().get('clusters')).toBe('a,gone')
    await mounted!.click(mounted!.find('fleet-cluster-choice'))
    const box = mounted!.find('fleet-cluster-box-gone')!
    await act(async () => { (mounted!.props(box).onChange as (e: unknown) => void)({ target: { checked: false } }) })
    await mounted!.settle()
    expect(query().get('clusters')).toBe('a')
    expect(mounted!.find('fleet-cell-gone')).toBeNull()
  })

  it('reads the clusters of the address without waiting for the features, then keeps to their number', async () => {
    featuresFetched = false
    answers = { a: () => page([]), b: () => page([]), c: () => page([]) }
    await open(['a', 'b', 'c'], '/fleet?tab=resources&clusters=a,b,c')
    expect(sent.map((s) => s.params.cluster)).toEqual(['a', 'b', 'c'])
    features = { multiCluster: { maxClustersPerPanel: 2 } }
    await act(async () => { go('/fleet?tab=resources&clusters=a,b,c&sort=name') })
    await mounted!.settle()
    expect(text('fleet-clipped')).toBe('The address names 3 clusters. Only the first 2 are read.')
    expect(sent.slice(3).map((s) => s.params.cluster)).toEqual(['a', 'b'])
  })

  it('chooses by itself after a short wait when the features do not answer', async () => {
    featuresFetched = false
    answers = { a: () => page([]), b: () => page([]) }
    const opened = Date.now()
    await open(['a', 'b'])
    await until(() => sent.length >= 2)
    expect(sent.map((s) => s.params.cluster)).toEqual(['a', 'b'])
    // not at once: the features had their 2 s
    expect(sent[0].at - opened).toBeGreaterThanOrEqual(1990)
  })

  it('says in the cell that a cluster with rows on screen is being read again', async () => {
    answers = { a: () => page([pod('web')]) }
    await open(['a'])
    answers = { a: never }
    await refresh()
    expect(cell('a')).toBe('name-a1 · Loading…')
    expect(rows()).toEqual(['name-a/n/web'])
  })

  it('says only what the last check found of rows just read from a cluster still listed as disconnected', async () => {
    answers = { a: () => page([pod('web')]) }
    await open(['a'])
    await healthBecomes(['a'], { a: 'disconnected' })
    answers = { a: () => page([pod('new')]) }
    await refresh()
    expect(rows()).toEqual(['name-a/n/new'])
    expect(cell('a')).toBe('name-a1 · Unreachable at the last check, rows may be old')
  })

  it('says which clusters were unreachable at the last check, and asks nothing for it', async () => {
    answers = { a: () => page([pod('web')]), b: () => page([pod('api')]) }
    await open(['a', 'b'])
    expect(cell('a')).toBe('name-a1')
    const asked = sent.length
    await healthBecomes(['a', 'b'], { a: 'disconnected' })
    expect(cell('a')).toBe('name-a1 · Unreachable at the last check, rows may be old')
    expect(cell('b')).toBe('name-b1')
    expect(rows()).toEqual(['name-b/n/api', 'name-a/n/web'])
    expect(sent.length).toBe(asked)
    await healthBecomes(['a', 'b'], {})
    expect(cell('a')).toBe('name-a1')
  })

  it('does not say there is nothing when a cluster with no rows has stopped answering since', async () => {
    answers = { a: () => page([]) }
    await open(['a'])
    await healthBecomes(['a'], { a: 'disconnected' })
    expect(text('fleet-empty')).toContain('No rows. Some clusters were unreachable at the last check or not read in full, so there may be pods.')
  })

  it('keeps Overview for the address without a tab, and reads nothing of Overview on Resources', async () => {
    answers = { a: () => page([]), b: () => page([]) }
    await open(['a', 'b'])
    expect(sent.every((s) => s.url === '/cluster/pods/page')).toBe(true)
    expect(mounted!.find('fleet-table')).toBeNull()
    // its own reads are not stood in for here: the table is what is looked for
    await act(async () => { go('/fleet') })
    await mounted!.settle()
    expect(mounted!.find('fleet-table')).not.toBeNull()
    expect(mounted!.find('fleet-pods-table')).toBeNull()
  })
})

const workload = (name: string, over: Record<string, unknown> = {}) => ({ namespace: 'n', name, status: 'Available', desired: 1, ready: 1, updated: 1, available: 1, image: 'nginx:1', created_at: '2026-12-26T00:00:00Z', health: 'ok', ...over })
const workloadRows = () => mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-workload-row').map((r) => r.childNodes.map((c) => c.textContent).slice(0, 8).join('|'))
const urls = () => sent.map((s) => `${s.url} ${String(s.params.cluster)}`)
const pickKind = async (kind: string) => {
  await mounted!.click(mounted!.find('fleet-kind'))
  await mounted!.click(mounted!.find(`fleet-kind-${kind}`))
  await mounted!.settle()
}
const deployments = '/fleet?tab=resources&kind=deployments'

describe('Fleet Resources of another kind', () => {
  it('reads only the chosen kind and keeps two clusters\' objects of one name apart', async () => {
    answers = {
      a: () => page([workload('web', { images_more: 1, desired: 3, ready: 3, updated: 3, available: 3 })]),
      b: () => page([workload('web', { status: 'Failed', reason: 'ProgressDeadlineExceeded', desired: 2, ready: 1, updated: 1, available: 1, health: 'error', image: 'nginx:2' })]),
    }
    await open(['a', 'b'], deployments)
    expect(urls()).toEqual(['/cluster/deployments/page a', '/cluster/deployments/page b'])
    expect(params()[0]).toEqual({ cluster: 'a', limit: 500, sort: 'health' })
    expect(sent.map((s) => s.timeout)).toEqual([12000, 12000])
    expect(workloadRows()).toEqual([
      'name-b|n|web|1/2|1|1|Failed|nginx:2',
      'name-a|n|web|3/3|3|3|Healthy|nginx:1+1',
    ])
    expect(mounted!.find('fleet-pods-table')).toBeNull()
    expect(cell('a')).toBe('name-a1')
    expect(noticed).toEqual([])
  })

  it('opens the object in its own cluster and on its own screen', async () => {
    for (const [kind, singular] of [['deployments', 'Deployment'], ['statefulsets', 'StatefulSet'], ['daemonsets', 'DaemonSet']]) {
      answers = { a: () => page([workload('web')]), b: () => page([workload('web')]) }
      await open(['a', 'b'], `/fleet?tab=resources&kind=${kind}`)
      const link = mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-workload-link')[1]
      await act(async () => { (mounted!.props(link).onClick as (e: unknown) => void)({ button: 0, defaultPrevented: false, preventDefault() {} }) })
      await mounted!.settle()
      expect(at.split('?')[0]).toBe(`/workloads/${kind}`)
      expect(query().get('cluster')).toBe('b')
      expect(query().get('detail')).toBe(`${singular}/n/web`)
      expect(chosen.pop()).toBe('b')
      await mounted!.unmount()
      mounted = null
      sent.length = 0
    }
  })

  it('drops the state and the order when the kind changes and keeps the rest', async () => {
    answers = { a: () => page([workload('web')]) }
    await open(['a'], '/fleet?tab=resources&clusters=a&namespace=shop&q=web&state=pending&sort=restarts&dir=desc')
    await pickKind('deployments')
    expect(Object.fromEntries(query())).toEqual({ tab: 'resources', clusters: 'a', namespace: 'shop', q: 'web', kind: 'deployments' })
    expect(params().at(-1)).toEqual({ cluster: 'a', limit: 500, sort: 'health', namespace: 'shop', q: 'web' })
    await pickKind('pods')
    expect(query().get('kind')).toBeNull()
  })

  it('does not read again a kind read within half a minute, and Refresh does', async () => {
    answers = { a: (p) => (p.passive ? page([pod('web')]) : page([workload('web')])) }
    await open(['a'])
    await pickKind('statefulsets')
    await pickKind('pods')
    expect(urls()).toEqual(['/cluster/pods/page a', '/cluster/statefulsets/page a'])
    expect(rows()).toEqual(['name-a/n/web'])
    await refresh()
    const reads = () => urls().filter((u) => u.startsWith('/cluster/'))
    await until(() => reads().length === 3)
    expect(reads().at(-1)).toBe('/cluster/pods/page a')
  })

  it('reads nothing when the window is focused again, however old the rows are', async () => {
    answers = { a: () => page([workload('web')]), b: () => page([workload('web')]) }
    await open(['a', 'b'], deployments)
    const reads = () => urls().filter((u) => u.startsWith('/cluster/'))
    expect(reads()).toHaveLength(2)
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true) })
    later.mockRestore()
    await wait(100)
    focusManager.setFocused(undefined)
    expect(reads()).toHaveLength(2)
  })

  const statusBadge = () => mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-workload-row')[0].childNodes[6].childNodes[0]

  it('draws a Deployment with none of its replicas available as broken, whatever its status says', async () => {
    answers = { a: () => page([workload('web', { status: 'Progressing', desired: 2, ready: 0, updated: 2, available: 0, health: 'error' })]) }
    await open(['a'], deployments)
    expect(String(mounted!.props(statusBadge()).className).split(' ')).toEqual(expect.arrayContaining(BADGE_CLASS.critical.split(' ')))
  })

  it('says on hover why a rollout stopped', async () => {
    answers = { a: () => page([workload('web', { status: 'Failed', reason: 'ProgressDeadlineExceeded', health: 'error' })]) }
    await open(['a'], deployments)
    expect(mounted!.props(statusBadge()).title).toBe('Failed: ProgressDeadlineExceeded')
  })

  it('shows the later image a search found the row by, with both on hover', async () => {
    answers = { a: () => page([workload('web', { images_more: 1, image_match: 'envoy:9' })]) }
    await open(['a'], `${deployments}&q=envoy`)
    const image = mounted!.findAll((n) => n.attributes?.['data-testid'] === 'fleet-workload-row')[0].childNodes[7]
    expect(image.textContent).toBe('envoy:9+1')
    expect(mounted!.props(image).title).toBe('nginx:1\nenvoy:9')
  })

  it('names the kind that has too many, and tells a server without the path from a cluster that is gone', async () => {
    answers = {
      a: fail(422, { code: 'too_many_objects', max: 5000, about: 6200 }),
      b: fail(422, { code: 'too_many_objects', max: 5000 }),
      c: fail(404, { detail: '404 page not found' }),
      d: fail(404, { detail: 'cluster not found' }),
    }
    await open(['a', 'b', 'c', 'd'], deployments)
    expect(['a', 'b', 'c', 'd'].map((id) => cell(id)!.slice(6))).toEqual([
      'Too many deployments (about 6,200). Choose a namespace.', 'Too many deployments (more than 5,000). Choose a namespace.',
      'Update needed', 'Cluster not found',
    ])
    expect(text('fleet-missing')).toBe('4 of 4 clusters are not in this table')
  })

  it('links a cluster that sent only its first rows to that kind\'s screen with the conditions', async () => {
    answers = { a: () => page([workload('web')], { total: 900 }) }
    await open(['a'], `${deployments}&namespace=shop&state=degraded`)
    expect(cell('a')).toBe('name-a1 of 900Open in Deployments')
    const open_ = mounted!.findAll((n) => n.textContent === 'Open in Deployments' && n.nodeName === 'A')[0]
    await act(async () => { (mounted!.props(open_).onClick as (e: unknown) => void)({ button: 0, defaultPrevented: false, preventDefault() {} }) })
    await mounted!.settle()
    expect(at.split('?')[0]).toBe('/workloads/deployments')
    expect(Object.fromEntries(query())).toEqual({ cluster: 'a', namespace: 'shop', state: 'degraded' })
  })
})

// What the AI is given of the tab (fleetContext), with the size limit every layer goes through.
describe('Fleet Resources as the AI reads it', () => {
  const last = () => enforceTokenBudget(told.at(-1) as unknown as VisibleDataLayer)
  const keys = (v: unknown): string[] => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : [])

  it('names each row\'s cluster and carries no link, kind or list the prompt would read as this cluster\'s', async () => {
    answers = { a: () => page([pod('web', { pod_ip: '10.0.0.9' })]), b: () => page([pod('web', { health: 'error', status: 'Error' })]), c: fail(403) }
    await open(['a', 'b', 'c'])
    const data = told.at(-1)!.data!
    expect((data.rows_on_page as Array<{ cluster: string; name: string }>).map((r) => `${r.cluster}/${r.name}`)).toEqual(['name-b/web', 'name-a/web'])
    expect((data.rows_needing_attention as Array<{ cluster: string }>).map((r) => r.cluster)).toEqual(['name-b'])
    expect(data.clusters).toEqual({ 'name-a': { cell: '1', rows_read: 1, total: 1 }, 'name-b': { cell: '1', rows_read: 1, total: 1 }, 'name-c': { cell: 'Permission needed' } })
    expect(data.clusters_not_in_table).toBe(1)
    expect(data.note).toBe('These rows come from several clusters. The tools read only the selected cluster (name-b).')
    for (const key of ['_link', 'visible_items', 'problematic_items', 'kind', 'pod_ip']) expect(keys(data)).not.toContain(key)
    expect(JSON.stringify(data)).not.toContain('10.0.0.9')
  })

  it('keeps two clusters of one display name apart', async () => {
    answers = { a: () => page([pod('web')]), b: () => page([pod('web')]) }
    await open(['a', 'b'])
    await act(async () => { client_.setQueryData(['clusters-accessible'], listed(['a', 'b']).map((c) => ({ ...c, display_name: 'prod' }))) })
    await mounted!.settle()
    const data = told.at(-1)!.data!
    expect(Object.keys(data.clusters as object)).toEqual(['prod (a)', 'prod (b)'])
    expect((data.rows_on_page as Array<{ cluster: string }>).map((r) => r.cluster).sort()).toEqual(['prod (a)', 'prod (b)'])
  })

  it('stays within the limit with ten full clusters and keeps each count', async () => {
    const full = (id: string) => () => page(Array.from({ length: 500 }, (_, i) => pod(`${id}-a-rather-long-workload-name-7d9f8b6c5-${i}`, { health: 'error' })), { total: 9000 })
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
    answers = Object.fromEntries(ids.map((id) => [id, full(id)]))
    perPage = 100
    await open(ids)
    await until(() => Object.values(told.at(-1)!.data!.clusters as Record<string, { total?: number }>).every((c) => c.total === 9000))
    const data = last().data!
    expect(new Blob([JSON.stringify(data)]).size).toBeLessThanOrEqual(8192)
    expect(Object.values(data.clusters as Record<string, unknown>)).toEqual(ids.map(() => ({ cell: '500 of 9,000', rows_read: 500, total: 9000 })))
    expect((data.rows_on_page as unknown[]).length).toBeGreaterThan(0)
  })

  it('turns to the other kind with its rows', async () => {
    answers = { a: (p) => (p.passive ? page([pod('web')]) : page([workload('api', { desired: 2, ready: 1, status: 'Progressing', health: 'warn' })])) }
    await open(['a'])
    expect(told.at(-1)!.data!.resource).toBe('pods')
    await pickKind('deployments')
    const data = told.at(-1)!.data!
    expect(data.resource).toBe('deployments')
    expect(data.rows_on_page).toEqual([{ cluster: 'name-a', namespace: 'n', name: 'api', status: 'Progressing', ready: '1/2', up_to_date: 1, available: 1 }])
  })
})
