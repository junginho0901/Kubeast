import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { act, createElement, type ReactElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { setHidden } from '@/utils/tableColumns'
import Applications from './Applications'
import ApplicationView from './ApplicationView'

const state = vi.hoisted(() => ({
  list: undefined as unknown, objects: undefined as unknown, helm: true, argo: undefined as unknown, opened: [] as unknown[],
  reads: 0, filters: null as { setSelectedNamespace: (v: string) => void } | null, asked: [] as unknown[], ai: null as { data: Record<string, unknown> } | null, fitted: [] as unknown[],
}))

vi.mock('@/services/api', () => ({
  api: {
    getNamespaces: async () => [],
    getApplications: async () => { state.reads += 1; if (state.list instanceof Error) throw state.list; return state.list },
    getApplicationObjects: async (app: string, namespaces: string[]) => { state.asked.push([app, namespaces]); if (state.objects instanceof Error) throw state.objects; return state.objects },
  },
}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: { source?: string; data: Record<string, unknown> } | null) => { if (s && (s.source ?? 'base') === 'base') state.ai = s } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => state.helm }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { gitops: { argocd: state.argo } } }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: (t: unknown) => state.opened.push(t) }) }))
vi.mock('@/components/NamespaceFilters', () => ({ NamespaceFilters: (p: typeof state.filters) => { state.filters = p; return null } }))
vi.mock('@/components/ui/TablePagination', () => ({ ListPager: () => null }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useFittedTable: () => (el: unknown) => { if (el) state.fitted.push(el) }, useAdaptiveTable: () => ({ containerRef: null, bodyRef: null, theadRef: null, firstRowRef: null, rowsPerPage: 50 }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const row = (key: string, source: string, more: object = {}) => ({
  key, name: key.split('/').pop(), namespace: 'shop', source, namespaces: ['shop'], status: 'healthy', stopped: [],
  workloads: { Deployment: 1 }, pods: { ready: 1, total: 1, error: 0, past_failed: 0 }, services: 1, ingresses: 0, pvcs: 0, ...more,
})
const list = (more: object = {}) => ({
  applications: [row('argocd/shop/x', 'argocd'), row('shop/release', 'helm'), row('shop/labelled', 'name')],
  none: { Deployment: 1, Pod: 5 }, not_read: {}, kinds_not_read: [], limited_to_namespaces: false, objects_read: 10,
  read_at: '2026-12-29T04:00:00Z', ...more,
})
const objects = (more: object = {}) => ({
  key: 'shop/web', name: 'web', namespace: 'shop', source: 'helm', status: 'healthy', stopped: [], namespaces: ['shop'],
  objects: [{ group: 'apps', kind: 'Deployment', namespace: 'shop', name: 'web', state: 'healthy', status: 'Available' }],
  counts: { Deployment: 1 }, total: 1, pods_total: 0, searched_namespaces: ['shop'], limited_to_namespaces: false,
  cluster_scoped_read: true, kinds_not_read: [], not_told: 0, read_at: '2026-12-29T04:00:00Z', ...more,
})

let screen: Mounted | undefined
async function open(el: ReactElement, at: string): Promise<Mounted> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  screen = await mount(createElement(MemoryRouter, { initialEntries: [at] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, el))))
  await screen.settle()
  return screen
}
const all = (m: Mounted, id: string): FakeNode[] => m.findAll((n) => n.attributes?.['data-testid'] === id)
// jsdom-less: widths are held by what the columns are given
const tags = (m: Mounted, name: string): FakeNode[] => m.findAll((n) => n.nodeName === name)
const classes = (m: Mounted, n: FakeNode | null): string[] => String(m.props(n).className ?? '').split(' ')

beforeEach(() => {
  state.list = list()
  state.objects = objects()
  state.helm = true
  state.argo = undefined
  state.opened = []
  state.reads = 0
  state.asked = []
  state.ai = null
  state.fitted = []
})
afterEach(async () => {
  await screen?.unmount()
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

describe('what the screens tell the AI', () => {
  it('the list: unknown and none apart, and a namespace-limited reading said', async () => {
    state.list = list({ applications: [{ ...row('shop/a', 'name'), status: 'unknown' }, { ...row('shop/b', 'name'), status: 'none' }, { ...row('shop/c', 'name'), status: 'none' }], limited_to_namespaces: true })
    await open(createElement(Applications), '/applications')
    expect(state.ai?.data.stats).toMatchObject({ unknown: 1, none: 2 })
    expect(state.ai?.data.limited_to_namespaces).toBe(true)
  })

  it('one application: what was not read of the cluster, only when it was not', async () => {
    state.objects = objects({ limited_to_namespaces: true, cluster_scoped_read: false })
    const m = await open(createElement(ApplicationView), '/applications/view?app=shop%2Fweb')
    expect(state.ai?.data).toMatchObject({ limited_to_namespaces: true, cluster_scoped_read: false })
    await m.unmount()
    state.objects = objects()
    await open(createElement(ApplicationView), '/applications/view?app=shop%2Fweb')
    expect(state.ai?.data.cluster_scoped_read).toBeUndefined()
  })
})

describe('the Applications list', () => {
  it('has one row for each application and one line for what has none (D1)', async () => {
    const m = await open(createElement(Applications), '/applications')
    expect(all(m, 'application-row')).toHaveLength(3)
    expect(all(m, 'application-name').map((n) => n.textContent).sort()).toEqual(['labelled', 'release', 'x'])
    expect(m.find('applications-none')?.textContent).toContain('No application (objects: 6)')
    expect(String(m.find('applications-none-link-Deployment')?.attributes.href)).toBe('/workloads/deployments?app=%28none%29&cluster=self')
    expect(m.find('applications-not-read')).toBeNull()
    expect(m.find('applications-not-live')).toBeNull()
  })

  it('gives the source room for app.kubernetes.io/instance and cuts a longer one, the words in its title', async () => {
    const m = await open(createElement(Applications), '/applications')
    const source = tags(m, 'TH')[1]
    expect((m.props(source).style as Record<string, string>)['--col-width']).toBe('192px')
    const cell = m.findAll((n) => n.nodeName === 'TD' && m.props(n).title === 'app.kubernetes.io/name')[0]
    expect(classes(m, cell.childNodes[0])).toContain('truncate')
  })

  it('keeps the screen-reader words inside the scroll box, so the page does not scroll sideways', async () => {
    const m = await open(createElement(Applications), '/applications')
    const box = tags(m, 'TABLE')[0].parentNode
    expect(classes(m, box)).toEqual(expect.arrayContaining(['relative', 'overflow-x-auto']))
  })

  it('folds Source first and Namespace only where that is not enough, and writes them under the name then', async () => {
    const m = await open(createElement(Applications), '/applications')
    const folds = (n: FakeNode) => (classes(m, n).includes('col-optional') ? 'first' : classes(m, n).includes('col-low') ? 'then' : 'never')
    const order = ['never', 'first', 'then', 'never', 'never', 'never', 'never', 'never', 'never']
    expect(tags(m, 'TH').map(folds)).toEqual(order)
    expect((all(m, 'application-row')[0].childNodes as FakeNode[]).map(folds)).toEqual(order)
    // problems first, then by name: the Argo CD application is the last of the three
    const under = all(m, 'application-under-name')[2]
    expect(classes(m, under)).toEqual(expect.arrayContaining(['hidden', 'in-data-[fold]:block']))
    expect(under.textContent).toBe('shop · Argo CD')
    expect(m.props(under).title).toBe('shop · Argo CD')
    // the Namespace is written there only once its own column has folded
    expect(classes(m, under.childNodes[0] as FakeNode)).toEqual(expect.arrayContaining(['hidden', 'in-data-[fold=low]:inline']))
  })

  it('writes under the name no column that Columns turned off', async () => {
    setHidden('applications', ['source'])
    let m = await open(createElement(Applications), '/applications')
    expect(all(m, 'application-under-name')[2].textContent).toBe('shop')
    await m.unmount()
    setHidden('applications', ['namespace'])
    m = await open(createElement(Applications), '/applications')
    expect(all(m, 'application-under-name')[2].textContent).toBe('Argo CD')
    setHidden('applications', [])
  })

  it('keeps the Pods count and its errors on one line', async () => {
    state.list = list({ applications: [row('shop/web', 'helm', { pods: { ready: 0, total: 2, error: 2, past_failed: 0 } })] })
    const m = await open(createElement(Applications), '/applications')
    const cell = all(m, 'application-row')[0].childNodes[5] as FakeNode
    // the row's name is made of its words: the count and the errors stay two words
    expect(cell.textContent).toBe('0/2 2 in error')
    expect(classes(m, cell)).toContain('whitespace-nowrap')
  })

  it('says it does not update by itself past 2,000 objects (D4)', async () => {
    state.list = list({ objects_read: 2001 })
    const m = await open(createElement(Applications), '/applications')
    expect(m.find('applications-not-live')).not.toBeNull()
  })

  it('reads again after 60 seconds, not in a hidden tab, and not past 2,000 objects (D4)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    const m = await open(createElement(Applications), '/applications')
    expect(state.reads).toBe(1)
    await wait()
    expect(state.reads).toBe(2)
    focusManager.setFocused(false)
    await wait()
    expect(state.reads).toBe(2)
    await m.unmount()
    focusManager.setFocused(undefined)
    state.list = list({ objects_read: 2001 })
    state.reads = 0
    await open(createElement(Applications), '/applications')
    await wait()
    expect(state.reads).toBe(1)
  })

  it('shows "–" for a kind refused in every namespace of the application, not 0', async () => {
    state.list = list({ kinds_not_read: [{ kind: 'Service', namespaces: ['shop'] }] })
    const m = await open(createElement(Applications), '/applications?namespace=shop')
    expect(all(m, 'application-row')[0].textContent).toContain('–Service was not read in shop.')
    expect(m.find('applications-notice')?.textContent).not.toContain('Choose other namespaces')
  })

  it('says "Not read." and not an empty list where nothing was read', async () => {
    state.list = list({ applications: [], none: {}, kinds_not_read: ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job', 'Pod'].map((kind) => ({ kind, namespaces: ['shop'] })) })
    const m = await open(createElement(Applications), '/applications?namespace=shop')
    expect(m.find('applications-nothing-read')?.textContent).toContain('Not read.')
    expect(m.find('applications-empty')).toBeNull()
    expect(m.find('stat-card-total')?.textContent).toContain('-')
  })

  it('says nothing was found in what was read, with no 0, where only part of the chosen was not read', async () => {
    state.list = list({ applications: [], none: {}, kinds_not_read: ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job', 'Pod'].map((kind) => ({ kind, namespaces: ['jobs'] })) })
    const m = await open(createElement(Applications), '/applications?namespace=empty,jobs')
    expect(m.find('applications-none-in-read')?.textContent).toContain('No applications found in what was read.')
    expect(m.find('applications-nothing-read')).toBeNull()
    expect(m.find('applications-empty')).toBeNull()
    expect(m.find('stat-card-total')?.textContent).toContain('-')
  })

  it('shows "–" and not 0 for a kind read nowhere, and names it', async () => {
    state.list = list({ kinds_not_read: [{ kind: 'Service' }] })
    const m = await open(createElement(Applications), '/applications')
    expect(m.find('applications-notice')?.textContent).toContain('Service was not read.')
    expect(all(m, 'application-row')[0].textContent).toContain('–Service was not read.')
  })

  it('shows the reason and no row when the list is refused', async () => {
    state.list = Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'no' } } })
    const m = await open(createElement(Applications), '/applications')
    expect(m.find('applications-refused')?.textContent).toContain('no')
    expect(all(m, 'application-row')).toHaveLength(0)
  })
})

describe('one application', () => {
  const at = '/applications/view?app=shop%2Fweb&namespace=shop'

  it('folds Namespace and Age, then Kind, where the name has no room, and never the name or the status', async () => {
    const m = await open(createElement(ApplicationView), at)
    expect(classes(m, tags(m, 'TABLE')[0])).toContain('table-fixed')
    expect(classes(m, tags(m, 'TABLE')[0].parentNode)).toEqual(expect.arrayContaining(['relative', 'overflow-x-auto']))
    const folds = (n: FakeNode) => (classes(m, n).includes('col-optional') ? 'first' : classes(m, n).includes('col-low') ? 'then' : 'never')
    const order = ['then', 'never', 'first', 'never', 'first']
    expect(tags(m, 'TH').map(folds)).toEqual(order)
    expect(tags(m, 'TD').map(folds)).toEqual(order)
    // the fitting is given the table's scroll box
    expect(state.fitted).toContain(tags(m, 'TABLE')[0].parentNode)
    // the kind under the name shows only where its column has folded
    const under = m.find('application-object-kind')
    expect(under?.textContent).toBe('Deployment')
    expect(classes(m, under)).toEqual(expect.arrayContaining(['hidden', 'in-data-[fold=low]:block']))
    // the name has no width of its own: it is the column useAdaptiveTable holds wide
    expect(classes(m, tags(m, 'TH')[1])).not.toContain('w-(--col-width)')
  })

  it('keeps the card\'s padding around the object table but on a phone, and lines the cells up with their headings', async () => {
    const m = await open(createElement(ApplicationView), at)
    const scroll = tags(m, 'TABLE')[0].parentNode!
    // a card whose first child's child is the table loses its padding (index.css): one box stands between
    const card = scroll.parentNode!.parentNode!
    expect(classes(m, card)).toEqual(expect.arrayContaining(['card', 'max-sm:p-0']))
    const sides = (n: FakeNode) => classes(m, n).filter((c) => c.startsWith('px-'))
    expect([...tags(m, 'TH'), ...tags(m, 'TD')].map(sides)).toEqual(Array(10).fill(['px-2']))
  })

  it('writes the Pod\'s word the server gives beside a workload\'s reason, and picks no Pod itself', async () => {
    const failing = [{ kind: 'Pod', namespace: 'shop', name: 'web-1-a', state: 'error', status: 'ImagePullBackOff' }]
    const reason = { kind: 'Deployment', namespace: 'shop', name: 'web', status: 'Failed' }
    state.objects = objects({ status: 'error', reason: { ...reason, pod_status: 'ImagePullBackOff' }, objects: failing })
    let m = await open(createElement(ApplicationView), at)
    expect(all(m, 'application-help')[0].textContent).toBe('Deployment web: Failed.Pod reason: ImagePullBackOff.')
    await m.unmount()
    state.objects = objects({ status: 'error', reason, objects: failing })
    m = await open(createElement(ApplicationView), at)
    expect(all(m, 'application-help')[0].textContent).toBe('Deployment web: Failed.')
  })

  it('says how many of a kind it shows where the server cut it, in the order the server gave', async () => {
    const o = (kind: string, name: string, state?: string) => ({ group: '', kind, namespace: 'shop', name, state })
    state.objects = objects({
      objects: [o('ConfigMap', 'config-0'), o('Deployment', 'z-broken', 'error'), o('Deployment', 'a-fine', 'healthy'), o('Secret', 'b'), o('Secret', 'a')],
      counts: { ConfigMap: 5000, Deployment: 300, Secret: 2 }, total: 5302,
    })
    const m = await open(createElement(ApplicationView), at)
    expect(all(m, 'application-kind-cut').map((n) => n.textContent)).toEqual(['Deployment: 2 of 300 shown.', 'ConfigMap: 1 of 5000 shown.'])
    const names = (group: string) => tags(m, 'TR').map((n) => String(n.attributes['data-name'] ?? '')).filter((n) => group.split(' ').includes(n))
    expect(names('z-broken a-fine')).toEqual(['z-broken', 'a-fine'])
    // a kind that is whole keeps its order by name
    expect(names('a b')).toEqual(['a', 'b'])
  })

  it('breaks a long status word and gives a cut kind its title', async () => {
    const m = await open(createElement(ApplicationView), at)
    const cells = tags(m, 'TD')
    expect(m.props(cells[0]).title).toBe('Deployment')
    expect(m.findAll((n) => n.textContent === 'Available' && n.nodeName === 'SPAN').map((n) => classes(m, n))[0]).toEqual(expect.arrayContaining(['min-w-0', 'break-words']))
  })

  it('writes the kinds a status is told from on one line, and counts the others until pressed', async () => {
    const at2 = (kind: string, namespaces?: string[]) => ({ kind, namespaces })
    state.objects = objects({ kinds_not_read: [at2('StatefulSet', ['shop']), at2('Secret', ['shop']), at2('CronJob', ['shop']), at2('ClusterRole'), at2('Job', ['jobs'])] })
    const m = await open(createElement(ApplicationView), at)
    const notice = m.find('application-notice')!
    expect(notice.textContent).toContain('Not read in shop: StatefulSet, CronJob.')
    expect(notice.textContent).toContain('Job was not read in jobs.')
    const rest = m.find('application-other-not-read')!
    expect(m.props(rest).open).toBe(false)
    expect(rest.textContent).toContain('Other kinds not fully read: 2')
    expect(rest.textContent).toContain('Secret was not read in shop.')
    expect(rest.textContent).toContain('ClusterRole was not read.')
  })

  it('names a single other kind without folding it', async () => {
    state.objects = objects({ kinds_not_read: [{ kind: 'Secret', namespaces: ['shop'] }] })
    const m = await open(createElement(ApplicationView), at)
    expect(m.find('application-notice')?.textContent).toBe('Secret was not read in shop.')
    expect(m.find('application-other-not-read')).toBeNull()
  })

  it('opens an object in its window (D2)', async () => {
    const m = await open(createElement(ApplicationView), at)
    await m.click(all(m, 'application-object')[0])
    expect(state.opened).toEqual([{ kind: 'Deployment', name: 'web', namespace: 'shop' }])
  })

  const cronLine = async (more: object) => {
    state.objects = objects({ objects: [
      { group: 'apps', kind: 'Deployment', namespace: 'shop', name: 'web' },
      { group: 'batch', kind: 'CronJob', namespace: 'shop', name: 'backup', ...more },
    ] })
    const m = await open(createElement(ApplicationView), at)
    const lines = all(m, 'application-cronjob-runs')
    expect(lines).toHaveLength(1)
    return lines[0].textContent ?? ''
  }

  it('writes on a CronJob only its stuck Job, its two times and the failed Job kept, in that order', async () => {
    const line = await cronLine({ stuck_job: 'backup-3', last_scheduled: '2026-12-29T01:00:00Z', last_success: '2026-12-29T01:02:00Z', failed_job: 'backup-1', failed_at: '2026-12-29T00:00:00Z' })
    expect(line).toMatch(/^Stuck Job: backup-3 · Last scheduled: .+ · Last success: .+ · Last failed Job kept: backup-1, failed .+ \(.+ ago\)$/)
  })

  it('shows how old an old failure is', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-12-29T12:00:00Z'))
    const line = await cronLine({ failed_job: 'backup-1', failed_at: '2026-09-28T11:00:00Z' })
    expect(line).toMatch(/^Last failed Job kept: backup-1, failed 2026-09-28 .+ \(92d ago\)$/)
  })

  it('says the time of a failed Job is not known, and that no success is recorded', async () => {
    const line = await cronLine({ last_scheduled: '2026-12-29T01:00:00Z', failed_job: 'backup-1' })
    expect(line).toMatch(/^Last scheduled: .+ · No success recorded · Last failed Job kept: backup-1, time not known$/)
  })

  it('does not call a namespace not read because the searched ones leave it out', async () => {
    state.objects = objects({ searched_namespaces: ['shop-jobs'] })
    const m = await open(createElement(ApplicationView), '/applications/view?app=shop%2Fweb&namespace=shop-jobs')
    expect(m.find('application-searched')?.textContent).toBe('Searched in: shop-jobs. The status is of these namespaces.')
    expect(m.find('application-notice')).toBeNull()
    expect(m.find('application-view')?.textContent).not.toMatch(/not read/i)
  })

  it('links to the Helm release only for who reads releases, and to Argo CD only with an address (D5)', async () => {
    state.helm = false
    let m = await open(createElement(ApplicationView), at)
    expect(m.find('application-helm-link')).toBeNull()
    await m.unmount()
    state.objects = objects({ source: 'argocd' })
    m = await open(createElement(ApplicationView), at)
    expect(m.find('application-gitops-link')).not.toBeNull()
    expect(m.find('application-argo-link')).toBeNull()
  })

  it('has the links where the address of Argo CD and the permission are there (D5)', async () => {
    let m = await open(createElement(ApplicationView), at)
    expect(String(m.find('application-helm-link')?.attributes.href)).toContain('/helm/releases/shop/web')
    await m.unmount()
    state.argo = { enabled: true, url: 'https://argo.example' }
    state.objects = objects({ source: 'argocd', installation: 'one' })
    m = await open(createElement(ApplicationView), at)
    expect(m.find('application-argo-link')?.attributes.href).toBe('https://argo.example/applications/web')
    expect(m.find('application-source')?.textContent).toBe('Source: Argo CD (one)')
  })

  it('searches what the address says each time it is opened (D2)', async () => {
    const m = await open(createElement(ApplicationView), at)
    await m.unmount()
    await open(createElement(ApplicationView), at)
    expect(state.asked).toEqual([['shop/web', ['shop']], ['shop/web', ['shop']]])
  })

  it('offers to search all namespaces where the chosen ones are refused', async () => {
    state.objects = Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'no' } } })
    const m = await open(createElement(ApplicationView), at)
    expect(m.find('application-search-all')).not.toBeNull()
  })

  it('says how many pods are shown and leaves the namespaces out of the link past 20 (D8)', async () => {
    const namespaces = Array.from({ length: 21 }, (_, i) => `ns${i}`)
    const pods = Array.from({ length: 200 }, (_, i) => ({ kind: 'Pod', namespace: 'ns0', name: `p${i}` }))
    state.objects = objects({ namespaces, objects: pods, total: 340, pods_total: 340, counts: { Pod: 340 } })
    const m = await open(createElement(ApplicationView), at)
    expect(m.find('application-pods-cut')?.textContent).toBe('200 of 340 Pods shown.')
    expect(String(m.find('application-graph-link')?.attributes.href)).not.toContain('namespace=')
    expect(String(m.find('application-pods-link')?.attributes.href)).toBe('/workloads/pods?app=shop%2Fweb&cluster=self')
    // in the same row box as the other groups' list links, so the space to the table is theirs
    expect(classes(m, m.find('application-pods-link')!.parentNode as FakeNode)).toEqual(expect.arrayContaining(['flex', 'flex-wrap']))
  })

  it('links each kind of the objects to its list with the filter (F22)', async () => {
    const m = await open(createElement(ApplicationView), at)
    expect(String(m.find('application-list-link-Deployment')?.attributes.href)).toBe('/workloads/deployments?namespace=shop&app=shop%2Fweb&cluster=self')
  })
})

describe('a first read of the list that takes long', () => {
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const held = () => {
    let answer!: (v: unknown) => void
    let fail!: (e: Error) => void
    state.list = new Promise((resolve, reject) => { answer = resolve; fail = reject })
    return { answer, fail }
  }
  // no settle(): the only timers that run are the ones the test advances
  async function start() {
    vi.useFakeTimers()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    screen = await mount(createElement(MemoryRouter, { initialEntries: ['/applications'] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(Applications)))))
    return screen
  }

  it('says so after 5 s, and not once the list is there', async () => {
    const read = held()
    const m = await start()
    await wait(4_900)
    expect(m.find('applications-slow')).toBeNull()
    await wait(100)
    const line = m.find('applications-slow')
    expect(line?.textContent).toBe('This is taking longer than usual.')
    expect(m.props(line).role).toBe('status')
    await act(async () => { read.answer(list()) })
    await wait(10)
    expect(all(m, 'application-row')).toHaveLength(3)
    expect(m.find('applications-slow')).toBeNull()
    // the reads made again say nothing of it
    held()
    await wait(61_000)
    await wait(6_000)
    expect(state.reads).toBe(2)
    expect(m.find('applications-slow')).toBeNull()
  })

  it('counts the 5 s again for another namespace', async () => {
    held()
    const m = await start()
    await wait(6_000)
    expect(m.find('applications-slow')).not.toBeNull()
    await act(async () => { state.filters!.setSelectedNamespace('shop') })
    await wait(0)
    expect(state.reads).toBe(2)
    expect(m.find('applications-slow')).toBeNull()
    await wait(4_900)
    expect(m.find('applications-slow')).toBeNull()
    await wait(100)
    expect(m.find('applications-slow')).not.toBeNull()
  })

  it('takes the line away when the read fails', async () => {
    const read = held()
    const m = await start()
    await wait(5_000)
    expect(m.find('applications-slow')).not.toBeNull()
    await act(async () => { read.fail(new Error('boom')) })
    await wait(10)
    expect(m.find('applications-failed-read')).not.toBeNull()
    expect(m.find('applications-slow')).toBeNull()
  })
})
