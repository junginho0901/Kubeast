import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-dom', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), createPortal: (children: unknown) => children }))

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../strings'
import type { LinkAccess } from './dataLinks'
import { ValueMenu } from './ValueMenu'
import { itemCount, soleItem, valueItemsOf, withoutAsk } from './valueItems'
import { navEntriesOf, navRange, panelNavSource, stepOfTimes, type NavEnv } from './valueNav'

// Where a value leads and the question to the AI: worked out from the row's labels and time and from what the view says
// is there, so they are tested as functions, then drawn once by the menu itself.

const allowAll: LinkAccess = { modules: { known: true, names: ['dashboards'] }, has: () => true, grant: () => null }
const TRACE = 'cd'.repeat(16)
const labels = { namespace: 'apps', pod: 'web-1', container: 'app', service: 'web', trace_id: TRACE, __name__: 'x' }
const row = { valueText: '3', valueRaw: '3', valueNumeric: '3', fieldName: 'm', labels, seriesName: 'm', valueTime: '1700000600000', stepMs: 60_000 }
const nav: NavEnv = {
  offered: ['prometheus', 'loki', 'tempo'], from: 'prometheus', metrics: true, range: { fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 }, stepMs: 15_000,
  expr: 'node_cpu{job="n"}', openTrace: () => {},
}
const args = { row, labels, write: (s: string) => s, cluster: 'kind-a', sameCluster: true, access: allowAll, nav }
const hrefOf = (e: { href?: string }) => new URL(e.href ?? '', 'https://console.invalid')

describe('where a value leads', () => {
  it('gives each store its entry made from the narrowest field, a trace the label names and the series taken apart', () => {
    const out = navEntriesOf(labels, row, nav, 'kind-a')
    expect(out.map((e) => [e.id, e.field])).toEqual([['logs', 'pod'], ['traces', 'pod'], ['trace', undefined], ['breakdown', undefined]])
    // the pod's own namespace goes with it, so a pod name two namespaces share reads one pod
    expect(hrefOf(out[0]).searchParams.get('expr')).toBe('{pod="web-1",namespace="apps"}')
    expect(hrefOf(out[1]).searchParams.get('expr')).toBe('{ resource.k8s.pod.name = "web-1" && resource.k8s.namespace.name = "apps" }')
    const split = hrefOf(out[3])
    // the series taken apart is read over the dashboard's range
    expect([split.searchParams.get('from'), split.searchParams.get('to')]).toEqual([String(nav.range.fromMs), String(nav.range.toMs)])
    expect(split.pathname).toBe('/metrics')
    expect(split.searchParams.get('expr')).toBe('node_cpu{job="n",namespace="apps",pod="web-1",container="app",service="web"}')
  })

  it('looks at the bucket that ends at the value\'s time, else at the dashboard\'s range', () => {
    expect(navRange(row, nav)).toEqual({ fromMs: 1_700_000_540_000, toMs: 1_700_000_600_000 })
    // a block or a cell that has its own width is read over it, from its start
    expect(navRange({ ...row, spanMs: 1_200_000 }, nav)).toEqual({ fromMs: 1_700_000_600_000, toMs: 1_700_001_800_000 })
    expect(navRange({ ...row, stepMs: undefined }, nav)).toEqual({ fromMs: 1_700_000_585_000, toMs: 1_700_000_600_000 })
    expect(navRange({ ...row, valueTime: undefined }, nav)).toEqual(nav.range)
    const logs = hrefOf(navEntriesOf(labels, row, nav, 'kind-a')[0])
    expect([logs.searchParams.get('from'), logs.searchParams.get('to')]).toEqual(['1700000540000', '1700000600000'])
    expect(stepOfTimes([10, 70, 130])).toBe(60_000)
    expect(stepOfTimes([10])).toBeUndefined()
  })

  it('puts the filters in effect into the Prometheus and Loki queries it writes', () => {
    const out = navEntriesOf({ pod: 'web-1' }, row, { ...nav, from: 'tempo', filters: [{ key: 'env', operator: '=', value: 'prod' }] }, 'kind-a')
    const exprs = Object.fromEntries(out.map((e) => [e.id, hrefOf(e).searchParams.get('expr')]))
    expect(exprs.logs).toContain('env="prod"')
    expect(exprs.cpu).toContain('env="prod"')
  })

  it('does not offer the store the panel reads, one the cluster lacks, or a name that is not plain', () => {
    expect(navEntriesOf({ pod: 'web-1' }, row, { ...nav, from: 'loki', expr: undefined }, 'kind-a').map((e) => e.id)).toEqual(['traces', 'cpu'])
    expect(navEntriesOf({ pod: 'web-1' }, row, { ...nav, offered: ['loki'], expr: undefined }, 'kind-a').map((e) => e.id)).toEqual(['logs'])
    expect(navEntriesOf({ pod: 'we"b', namespace: 'a b' }, row, nav, 'kind-a')).toEqual([])
    // a service stands for itself in the traces: no namespace condition a span may not carry
    const byService = navEntriesOf({ service: 'web', namespace: 'apps' }, row, nav, 'kind-a')
    const traces = byService.find((e) => e.id === 'traces')
    expect(traces?.field).toBe('service')
    expect(hrefOf(traces ?? {}).searchParams.get('expr')).toBe('{ resource.service.name = "web" }')
  })

  it('takes the series apart only for one metric name, with the Metrics screen on, and drops a trace id that is not one', () => {
    expect(navEntriesOf(labels, row, { ...nav, expr: 'rate(x[5m])' }, 'kind-a').map((e) => e.id)).not.toContain('breakdown')
    expect(navEntriesOf(labels, row, { ...nav, metrics: false }, 'kind-a').map((e) => e.id)).not.toContain('breakdown')
    expect(navEntriesOf({ ...labels, trace_id: 'nope' }, row, nav, 'kind-a').map((e) => e.id)).not.toContain('trace')
    expect(navEntriesOf(labels, row, { ...nav, openTrace: undefined }, 'kind-a').map((e) => e.id)).not.toContain('trace')
    // and only where a trace store is there to read it
    expect(navEntriesOf(labels, row, { ...nav, offered: ['prometheus', 'loki'] }, 'kind-a').map((e) => e.id)).not.toContain('trace')
  })

  it('reads the panel\'s store and its one metric query, with a variable left in it giving none', () => {
    expect(panelNavSource([{ expr: 'up' }], (s) => s)).toEqual({ from: 'prometheus', expr: 'up' })
    expect(panelNavSource([{ store: 'loki', expr: '{a="b"}' }], (s) => s)).toEqual({ from: 'loki' })
    expect(panelNavSource([{ expr: 'up' }, { expr: 'down' }], (s) => s)).toEqual({ from: 'prometheus' })
    expect(panelNavSource([{ expr: 'up_$env' }], (s) => s)).toEqual({ from: 'prometheus' })
    expect(panelNavSource([{ store: 'jaeger', expr: '' }], (s) => s)).toEqual({ from: 'tempo' })
  })
})

describe('the items of a value with where it leads and the question', () => {
  const askAbout = vi.fn()

  it('counts the entries as items, and the question as none', () => {
    const items = valueItemsOf({ ...args, askAbout })
    expect(items.nav?.length).toBe(4)
    expect(typeof items.ask).toBe('function')
    expect(itemCount(items)).toBe(items.chips.length + items.links.length + 4)
    expect(itemCount(withoutAsk(items))).toBe(itemCount(items))
    expect(withoutAsk(items).ask).toBeUndefined()
  })

  it('holds the four rules of a console address: each turned off alone leaves no entry', () => {
    expect(valueItemsOf({ ...args, access: { ...allowAll, modules: { known: true, names: [] } } }).nav).toBeUndefined()
    expect(valueItemsOf({ ...args, access: { ...allowAll, has: () => false } }).nav).toBeUndefined()
    expect(valueItemsOf({ ...args, access: { ...allowAll, grant: () => ['apps'] } }).nav).toBeUndefined()
    expect(valueItemsOf({ ...args, sameCluster: false }).nav).toBeUndefined()
    expect(valueItemsOf({ ...args, nav: undefined }).nav).toBeUndefined()
  })

  it('keeps a stat tile\'s one link going straight, the question being no item', () => {
    const items = valueItemsOf({ ...args, labels: {}, row: { ...row, labels: {} }, links: [{ title: 'x', url: 'https://example.com' }], askAbout })
    expect(soleItem(items)).toEqual({ link: expect.objectContaining({ title: 'x' }) })
  })

  it('asks with the labels and the time of the value only, and sends nothing itself', () => {
    const items = valueItemsOf({ ...args, askAbout })
    askAbout.mockClear()
    expect(askAbout).not.toHaveBeenCalled()
    items.ask?.()
    expect(askAbout).toHaveBeenCalledTimes(1)
    expect(askAbout.mock.calls[0]).toEqual([`container=app, namespace=apps, pod=web-1, service=web, trace_id=${TRACE}`, 1_700_000_600_000])
  })
})

describe('the menu draws them', () => {
  afterEach(() => vi.unstubAllGlobals())

  for (const lng of ['en', 'ko'] as const) {
    it(`names each entry and ends with the question, in ${lng}`, async () => {
      const i18n = i18next.createInstance()
      await i18n.use(initReactI18next).init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
      addDashboardsStrings(i18n)
      vi.stubGlobal('document', { body: {}, addEventListener() {}, removeEventListener() {} })
      const items = valueItemsOf({ ...args, askAbout: () => {} })
      const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ValueMenu, { items, anchor: { left: 0, right: 0, top: 0, bottom: 0 }, onClose: () => {} })))
      for (const id of ['logs', 'traces', 'trace', 'breakdown']) expect(html).toContain(`data-nav="${id}"`)
      expect(html.lastIndexOf('data-testid="value-menu-ask"')).toBeGreaterThan(html.lastIndexOf('data-nav="breakdown"'))
      expect(html).toContain(i18n.t('dashboards.valueMenu.ask'))
      expect(html).not.toContain('dashboards.valueMenu')
      // the screens keep their English names in Korean
      expect(html).toMatch(/Explore/)
      expect(html).toMatch(/Metrics/)
    })
  }
})

describe('the values of a series kube-state-metrics measured', () => {
  // a Deployment's series keeps the pod, service and container of kube-state-metrics' scrape (honorLabels)
  const KSM_ROW = { job: 'kube-state-metrics', instance: '10.0.1.5:8080', namespace: 'shop', deployment: 'web', pod: 'kps-kube-state-metrics-6d8f9c7b5-x2x4k', service: 'kps-kube-state-metrics', container: 'kube-state-metrics' }

  it('lead from the namespace, never from the exporter\'s Pod, container or Service', () => {
    const out = navEntriesOf(KSM_ROW, row, nav, 'kind-a')
    expect(out.length).toBeGreaterThan(0)
    expect(out.map((e) => e.field).filter((f) => f && f !== 'namespace')).toEqual([])
    expect(JSON.stringify(out)).not.toContain('kube-state-metrics-6d8f9c7b5')
  })
})

describe('a panel of a second Prometheus', () => {
  it('names its store on the link that takes its series apart, and a panel of the default store names none', () => {
    expect(panelNavSource([{ expr: 'up', source: 'long' }], (s) => s)).toEqual({ from: 'prometheus', expr: 'up', source: 'long' })
    const href = (n: NavEnv) => navEntriesOf({ pod: 'p1' }, { ...row, labels: { pod: 'p1' } }, n, 'kind-a').find((e) => e.id === 'breakdown')!.href!
    expect(new URL(href({ ...nav, expr: 'up', source: 'long' }), 'http://x').searchParams.get('source')).toBe('long')
    expect(new URL(href({ ...nav, expr: 'up' }), 'http://x').searchParams.has('source')).toBe(false)
  })
})
