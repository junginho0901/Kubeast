import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from './ExplorePage'
import { WORDS } from '../dashboardLayer'
import { exploreLayer, stateOf, type ExploreShown } from './exploreLayer'
import type { PanelRead } from '../usePanelResult'

// The Explore screen as it opens: its header action, the query box, the panel the answer goes in, "Add to dashboard"
// for a person who may change a dashboard of the cluster only, what it tells the floating chat, and its colours in
// the four colour modes.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/explore',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
}

function draw(address: string, perms: string[], namespaces?: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': perms }, cluster_namespaces: namespaces ? { 'kind-a': namespaces } : {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  // the cluster's features are in (a Loki and Tempo cluster): a run waits for the kind of its stores
  qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}
const tag = (html: string, testId: string) => html.match(new RegExp(`<[a-z]+[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? ''

describe('the Explore screen', () => {
  const WRITER = ['resource.dashboard.read', 'resource.dashboard.write', 'resource.prometheus.read', 'resource.pod.read']

  it('opens with its header action, the query box and no answer until a query runs', () => {
    const html = draw('/explore?cluster=kind-a', WRITER)
    expect(html).toContain('>Explore</span></h1>')
    expect(tag(html, 'explore-run')).toContain('class="btn btn-primary')
    const box = tag(html, 'explore-query')
    // the box is the Monaco editor's frame: the text it holds is its data-value, and its loading line holds the box's size
    expect(box).toMatch(/^<div/)
    expect(box).toContain('data-value=""')
    expect(box).toContain('data-store="prometheus"')
    expect(html).toContain('A PromQL query, such as')
    expect(html).toContain('rate(http_requests_total[5m])')
    expect(html).toContain('Enter runs the query and Shift+Enter adds a line.')
    expect(html).toContain('data-testid="explore-not-run"')
    expect(html).not.toContain('Cluster:')
    expect(html).not.toContain('border-dashed')
    expect(html).not.toContain('data-icon="sparkles"')
    expect(html).not.toContain('data-testid="explore-add"')
    expect(Object.values(api).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('runs a query in its address at once, in the panel kind it names, the panel parts of the view drawing it', () => {
    const html = draw('/explore?cluster=kind-a&store=prometheus&expr=sum(up)&kind=stat&from=now-6h&to=now', WRITER)
    expect(html).toContain('data-testid="explore-ran"')
    expect(html).toMatch(/data-testid="dashboard-panel" data-panel="explore" data-kind="stat"/)
    expect(html).toContain('data-value="sum(up)"')
    expect(html).toContain('Time range: Last 6h')
    expect(html).toContain('Panel: stat')
  })

  it('offers "Add to dashboard" as a row action only to a person who may change a dashboard of the cluster', () => {
    const address = '/explore?cluster=kind-a&expr=up'
    expect(tag(draw(address, WRITER), 'explore-add')).toContain('class="btn-row')
    expect(draw(address, ['resource.dashboard.read', 'resource.prometheus.read'])).not.toContain('data-testid="explore-add"')
    expect(draw(address, WRITER, ['web'])).not.toContain('data-testid="explore-add"')
  })

  it('draws a LogQL query as logs, the kind fixed', () => {
    const html = draw('/explore?cluster=kind-a&store=loki&expr=%7Bapp%3D%22web%22%7D&kind=stat', WRITER)
    expect(html).toMatch(/data-kind="logs"/)
    // how the store draws a query is in the help popover now, closed here; one kind is no picker
    expect(html).not.toContain('A LogQL log query is drawn')
    expect(html).toContain('data-testid="explore-keys-toggle"')
    expect(html).not.toContain('data-testid="explore-kind"')
  })
})

describe('what Explore tells the floating chat', () => {
  const ran = { expr: 'sum by (pod) (rate(x[5m]))', kind: 'timeseries', from: 'now-1h', to: 'now', fromMs: 1000, toMs: 2000 }
  const read = (over: Partial<PanelRead>): PanelRead => ({ result: null, loading: false, refreshing: false, unavailable: false, ...over })
  const shown = (over: Partial<ExploreShown>): ExploreShown => ({ store: 'prometheus', cluster: 'kind-a', written: ran.expr, ran, read: read({}), ...over })
  const frame = (name: string, values: (number | null)[]) => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i), values })

  it('says each state, and no count of an answer it has not read', () => {
    const states = [
      shown({ ran: null, written: 'up' }),
      shown({ read: read({ loading: true }) }),
      shown({ read: read({ error: { response: { status: 403, data: { detail: 'You do not hold resource.prometheus.read' } } } }) }),
      shown({ read: read({ error: new Error('timeout') }) }),
      shown({ read: read({ unavailable: true, result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false } }) }),
      shown({ read: read({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false } }) }),
    ]
    expect(states.map(stateOf)).toEqual(['not_run', 'loading', 'refused', 'failed', 'no_prometheus', 'no_data'])
    const layers = states.map(exploreLayer)
    expect(layers[0]).toEqual({ source: 'base', summary: 'Explore · PromQL on kind-a · no query run yet', data: { screen: 'explore', store: 'prometheus', language: 'PromQL', cluster: 'kind-a', state: 'not_run', written: 'up' } })
    expect(layers[2].data?.reason).toBe('You do not hold resource.prometheus.read')
    expect(layers[3].data?.reason).toBe('timeout')
    for (const l of layers) {
      expect(l.data).not.toHaveProperty('series')
      expect(l.data).not.toHaveProperty('log_lines')
    }
  })

  it("says a read past the limit as the panel says it: the server's words and the wait its Retry-After named", () => {
    const detail = 'too many dashboard queries: 240 a minute for each person on this server; the next in 7 s'
    const limited = shown({ read: read({ error: { response: { status: 429, headers: { 'retry-after': '7' }, data: { detail } } } }) })
    expect(stateOf(limited)).toBe('limited')
    const layer = exploreLayer(limited)
    expect(layer.summary).toBe('Explore · PromQL on kind-a · timeseries · read limit reached, the next read in 7 s')
    expect(layer.data).toMatchObject({ state: 'limited', retry_after_s: 7, reason: detail })
    expect(layer.data).not.toHaveProperty('series')
    const noWait = exploreLayer(shown({ read: read({ error: { response: { status: 429, headers: {}, data: { detail: 'too many log searches: 20 per minute' } } } }) }))
    expect(noWait.summary).toBe('Explore · PromQL on kind-a · timeseries · read limit reached')
    expect(noWait.data).not.toHaveProperty('retry_after_s')
  })

  it("says a query the store stopped as the panel's layer does, with the server's reason", () => {
    const reason = 'the metrics store stopped this query at its limit: too many samples'
    const heavy = shown({ read: read({ error: { response: { status: 422, headers: {}, data: { detail: reason } } } }) })
    expect(stateOf(heavy)).toBe('too_heavy')
    const layer = exploreLayer(heavy)
    expect(layer.summary).toBe(`Explore · PromQL on kind-a · timeseries · ${WORDS.too_heavy}`)
    expect(layer.data).toMatchObject({ state: 'too_heavy', reason })
    expect(layer.data).not.toHaveProperty('series')
  })

  it('says an answer outside the namespaces with the metric names the server sent, and no count', () => {
    const empty = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }
    const outside = shown({ read: read({ result: { ...empty, outOfScope: ['node_cpu_seconds_total'] } }) })
    expect(stateOf(outside)).toBe('out_of_scope')
    const layer = exploreLayer(outside)
    expect(layer.summary).toBe('Explore · PromQL on kind-a · timeseries · outside your namespaces: node_cpu_seconds_total')
    expect(layer.data).toMatchObject({ state: 'out_of_scope', out_of_scope: ['node_cpu_seconds_total'] })
    for (const key of ['series', 'more_series', 'latest']) expect(layer.data).not.toHaveProperty(key)
    const beside = exploreLayer(shown({ read: read({ result: { ...empty, frames: [frame('a', [1])], outOfScope: ['node_load1'] } }) }))
    expect(beside.data).toMatchObject({ state: 'shown', series: 1, out_of_scope: ['node_load1'] })
    expect(exploreLayer(shown({ read: read({ result: empty }) })).data).not.toHaveProperty('out_of_scope')
  })

  it('tells the series with their latest values, or the newest lines cut short', () => {
    const series = exploreLayer(shown({ written: 'up', read: read({ result: { frames: [frame('a', [1, 2, null]), frame('b', [null, null])], moreSeries: 3, logs: [], logsTruncated: false } }) }))
    expect(series.summary).toBe('Explore · PromQL on kind-a · timeseries · 2 series (+3 not drawn)')
    expect(series.data).toMatchObject({ query: ran.expr, written: 'up', series: 2, more_series: 3, latest: [{ name: 'a', latest: 2 }, { name: 'b', latest: null }], range: { from: 'now-1h', to: 'now' } })
    const line = { ts: '2026-12-04T00:00:00Z', namespace: 'web', pod: 'web-1', container: 'app', line: 'x'.repeat(500) }
    const logs = exploreLayer(shown({ store: 'loki', ran: { ...ran, kind: 'logs' }, read: read({ result: { frames: [], moreSeries: 0, logs: Array(8).fill(line), logsTruncated: true } }) }))
    expect(logs.summary).toBe('Explore · LogQL on kind-a · logs · 8 lines')
    expect(logs.data).toMatchObject({ log_lines: 8, log_lines_cut: true })
    expect((logs.data?.newest_lines as { line: string }[]).map((l) => l.line.length)).toEqual([200, 200, 200, 200, 200])
  })
})

describe('its colours in the four colour modes', () => {
  // The colour classes the screen writes, each on the grounds it is drawn on: the page (slate-900), a card, the
  // suggestion list and the window (slate-800), a text box and the active suggestion (slate-700).
  const PAIRS: [string, string][] = [
    ['ink', 'slate-900'], ['ink', 'slate-800'], ['ink', 'slate-700'],
    ['slate-400', 'slate-900'], ['slate-400', 'slate-800'], ['slate-400', 'slate-700'],
    ['notice-text-failed', 'slate-900'], ['notice-text-failed', 'slate-800'], ['notice-text-empty', 'slate-900'],
    ['primary-400', 'slate-800'],
  ]
  const FILES = ['ExplorePage.tsx', 'QueryBox.tsx', 'AddToDashboardDialog.tsx']

  it('writes no text colour but those', () => {
    const used = new Set<string>()
    for (const f of FILES) {
      const src = readFileSync(join(process.cwd(), 'src', 'modules', 'dashboards', 'explore', f), 'utf8')
      for (const m of src.matchAll(/(?<![\w-])(?:placeholder-|text-)((?:ink|white|slate|gray|primary|red|amber|green|emerald|yellow|notice)[\w-]*)/g)) used.add(m[1])
    }
    expect([...used].filter((c) => !PAIRS.some(([fg]) => fg === c))).toEqual([])
  })

  it("holds each pair to WCAG's 4.5:1 for text in every mode, by the token contrast check's own reading of the tokens", () => {
    type Colour = { r: number; g: number; b: number; a: number }
    const check = createRequire(import.meta.url)(join(process.cwd(), 'scripts', 'token-contrast.mjs')) as {
      modeVars: (theme: string, index: string, mode: string) => { vars: Map<string, string> }
      tokenColour: (spec: string, vars: Map<string, string>) => Colour
      ratio: (fg: Colour, bg: Colour) => number
    }
    const theme = readFileSync(join(process.cwd(), 'node_modules', 'tailwindcss', 'theme.css'), 'utf8')
    const index = readFileSync(join(process.cwd(), 'src', 'index.css'), 'utf8')
    const below: string[] = []
    for (const mode of ['default', 'dark', 'light', 'hc']) {
      const { vars } = check.modeVars(theme, index, mode)
      for (const [fg, bg] of PAIRS) {
        const f = check.tokenColour(fg, vars)
        const g = check.tokenColour(bg, vars)
        expect([f.a, g.a], `${fg} and ${bg} are opaque in ${mode}`).toEqual([1, 1])
        const r = check.ratio(f, g)
        if (r < 4.5) below.push(`${mode}: ${fg} on ${bg} ${r.toFixed(2)}`)
      }
    }
    expect(below).toEqual([])
  })
})
