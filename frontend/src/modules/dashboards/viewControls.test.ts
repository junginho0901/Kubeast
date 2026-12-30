import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { loadRecent, quickOf, rangeProblem, saveRecent, withRecent, zoneChoices, RECENT_MAX, refreshChoices } from './timeRange'
import { commonReasonOf, panelShownStore, type PanelShown } from './panelState'
import { dashboardLayer, type DashboardAbout } from './dashboardLayer'
import { CommonReasonProvider, ReadIssuesBar } from './readIssues'
import { ReadNote } from './PanelFrame'
import VariablesBar from './VariablesBar'
import StatPanel from './panels/StatPanel'
import { statStates } from './panels/summary'
import type { Panel } from './model'
import type { Frame } from './queries'
import type { PanelProps, PanelResult } from './panels/common'
import { rolesRead, withSteps } from '@/testing/colourRoles'

// The view's controls (time range popover, refresh, pause), the one line the head says for reads that failed alike,
// what the floating chat is told of them, and that the view draws no browser form control.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const NOW = Date.UTC(2026, 11, 3, 6, 30, 0)

describe('the time range popover', () => {
  it('names a quick range and keeps the others in the recent list, once, newest first, at most five', () => {
    expect(quickOf({ from: 'now-6h', to: 'now' })?.key).toBe('6h')
    expect(quickOf({ from: 'now-6h', to: 'now-1h' })).toBeNull()
    expect(withRecent([], { from: 'now-6h', to: 'now' })).toEqual([])
    let list = withRecent([], { from: '2026-12-01 00:00', to: '2026-12-02 00:00' })
    list = withRecent(list, { from: 'now-1h', to: 'now-5m' })
    list = withRecent(list, { from: '2026-12-01 00:00', to: '2026-12-02 00:00' })
    expect(list.map((r) => r.from)).toEqual(['2026-12-01 00:00', 'now-1h'])
    for (let i = 0; i < 9; i++) list = withRecent(list, { from: `now-${i + 2}d`, to: 'now-1d' })
    expect(list).toHaveLength(RECENT_MAX)
  })

  it('keeps the recent ranges in the browser, and reads nothing wrong from it', () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    saveRecent([{ from: 'now-3d', to: 'now-1d' }], storage)
    expect(loadRecent(storage)).toEqual([{ from: 'now-3d', to: 'now-1d' }])
    store.set('kubeast.dashboards.recentRanges', '{"not":"a list"}')
    expect(loadRecent(storage)).toEqual([])
    store.set('kubeast.dashboards.recentRanges', '[{"from":1},{"from":"a","to":"b"}]')
    expect(loadRecent(storage)).toEqual([{ from: 'a', to: 'b' }])
    expect(loadRecent(undefined)).toEqual([])
  })

  it('says which typed time cannot be used', () => {
    expect(rangeProblem({ from: 'now-6h', to: 'now' }, NOW)).toBeNull()
    expect(rangeProblem({ from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }, NOW)).toBeNull()
    expect(rangeProblem({ from: 'yesterday', to: 'now' }, NOW)).toBe('from')
    expect(rangeProblem({ from: 'now-1h', to: 'later' }, NOW)).toBe('to')
    expect(rangeProblem({ from: 'now', to: 'now-1h' }, NOW)).toBe('order')
  })

  it('offers the browser time and UTC, and the dashboard\'s own zone when it is another', () => {
    expect(zoneChoices(undefined)).toEqual(['browser', 'utc'])
    expect(zoneChoices('utc')).toEqual(['browser', 'utc'])
    expect(zoneChoices('Asia/Seoul')).toEqual(['browser', 'utc', 'Asia/Seoul'])
  })

  it('offers the dashboard\'s own refresh first when it is none of the usual', () => {
    expect(refreshChoices('')[0]).toBe('')
    expect(refreshChoices('45s')[0]).toBe('45s')
    expect(refreshChoices('1m').filter((r) => r === '1m')).toHaveLength(1)
  })
})

const about: DashboardAbout = { id: 'd1', title: 'Overview', cluster: 'c', from: 'now-1h', to: 'now', panels: 3, state: 'shown' }
const shown = (over: Partial<PanelShown>): PanelShown => ({ title: 't', kind: 'timeseries', state: 'shown', ...over })

describe('reads that failed alike', () => {
  const failed = { state: 'failed', reason: 'the store did not answer' } as const

  it('says the reason that two or more panels share, the most shared first, and none for one panel', () => {
    expect(commonReasonOf({ a: shown(failed) })).toBeNull()
    expect(commonReasonOf({ a: shown(failed), b: shown({ state: 'refused', reason: 'no permission' }) })).toBeNull()
    expect(commonReasonOf({ a: shown(failed), b: shown(failed), c: shown({ state: 'refused', reason: 'no permission' }), d: shown({ state: 'shown' }) }))
      .toEqual({ reason: 'the store did not answer', panels: 2, retryAfterS: null })
    expect(commonReasonOf({ a: shown({ state: 'limited', reason: 'limit', retry_after_s: 3 }), b: shown({ state: 'limited', reason: 'limit', retry_after_s: 7 }) })?.retryAfterS).toBe(7)
  })

  it('tells the floating chat the shared reason and the pause, and no value', () => {
    const layer = dashboardLayer({ ...about, refresh: '30s', paused: true, timezone: 'utc' }, { a: shown(failed), b: shown(failed) })
    expect(layer.data).toMatchObject({ common_failure: { panels: 2, reason: 'the store did not answer' }, refresh: { every: '30s', paused: true }, time_zone: 'utc' })
    expect(layer.summary).toContain('2 panels failed the same way: the store did not answer')
    expect(layer.summary).toContain('refresh every 30s paused by the viewer')
    const off = dashboardLayer({ ...about, refresh: '' }, { a: shown({}) })
    expect(off.data).toMatchObject({ refresh: { every: 'off' } })
    expect(off.data).not.toHaveProperty('common_failure')
    expect(dashboardLayer(about, {}).data).not.toHaveProperty('refresh')
  })

  it('says it once at the head and keeps each panel\'s buttons, its words short', () => {
    const store = panelShownStore()
    store.tell('a', shown(failed))
    store.tell('b', shown(failed))
    const qc = new QueryClient()
    const wrap = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, child)))
    const head = wrap(createElement(ReadIssuesBar, { store, cluster: 'c1' }))
    expect(head).toContain('data-testid="dashboard-read-issue"')
    expect(head).toContain('2 panels could not be read the same way: the store did not answer')
    expect(head).toContain('Try again')
    const err = Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'the store did not answer' } } })
    const read = { result: null, loading: false, refreshing: false, unavailable: false, error: err, retry: () => {} }
    const note = wrap(createElement(CommonReasonProvider, { store, children: createElement(ReadNote, { panel: { kind: 'timeseries' }, read, onQueries: () => {} }) }))
    expect(note).toContain('Same reason as at the top of the page.')
    expect(note).not.toContain('Could not read: the store did not answer')
    expect(note).toContain('data-testid="panel-retry"')
    expect(note).toContain('data-testid="panel-notice-queries"')
  })

  it('puts the sentence and its buttons in the middle of the panel, across and down', () => {
    const empty = { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel: { kind: 'logs' }, read: empty, skipped: ['Query A was not sent.'], onQueries: () => {} })))
    const classes = (testId: string) => new RegExp(`<[a-z]+ class="([^"]*)"[^>]*data-testid="${testId}"`).exec(html)?.[1].split(' ') ?? []
    expect(classes('panel-notice')).toEqual(expect.arrayContaining(['items-center', 'justify-center']))
    expect(classes('panel-skipped')).toEqual(expect.arrayContaining(['justify-center', 'text-center']))
    const row = /<div class="([^"]*)"><button[^>]*data-testid="panel-notice-queries"/.exec(html)?.[1].split(' ') ?? []
    expect(row).toContain('justify-center')
  })

  it('folds the status and the sent queries under an error, and explains an empty search with its range', () => {
    const render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, child))
    const err = Object.assign(new Error('x'), { response: { status: 400, data: { detail: 'bad query' } } })
    const failedRead = { result: null, loading: false, refreshing: false, unavailable: false, error: err, retry: () => {} }
    const html = render(createElement(ReadNote, { panel: { kind: 'logs' }, read: failedRead, sentQueries: [{ refId: 'A', expr: '{app="x"}' }] }))
    expect(html).toContain('data-testid="panel-error-detail"')
    expect(html).toContain('The server answered with status 400.')
    expect(html).toContain('A: {app=&quot;x&quot;}')
    const empty = { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
    const none = render(createElement(ReadNote, { panel: { kind: 'logs' }, read: empty, sent: 1, storeEmpty: 'traceLogs', range: { fromMs: 0, toMs: 3_600_000 } }))
    expect(none).toContain('data-testid="panel-empty-why"')
    expect(none).toContain('data-kind="traceLogs"')
    expect(none).toContain('data-testid="panel-empty-range"')
    // an answer with nothing in it has no suggestion to open: the button is for an answer that holds data
    expect(none).not.toContain('suggest')
    expect(render(createElement(ReadNote, { panel: { kind: 'timeseries' }, read: empty, sent: 1 }))).not.toContain('panel-empty-suggest')
  })

  it('says its own reason on a panel when the head says another, and a lone failure in full', () => {
    const err = Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'only here' } } })
    const read = { result: null, loading: false, refreshing: false, unavailable: false, error: err }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel: { kind: 'timeseries' }, read })))
    expect(html).toContain('Could not read: only here')
    expect(html).not.toContain('data-testid="panel-retry"')
  })

  it('says in its middle why nothing was sent or that the trace is not in the store, and "No data" only for an empty read', () => {
    const empty = { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
    const draw = (extra: { skipped?: string[]; traceStore?: string }) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel: { kind: 'logs' }, read: empty, ...extra })))
    const skipped = draw({ skipped: ["Query A: it is a victorialogs query, and this cluster's log store is loki. It was not sent."] })
    expect(skipped).toContain('data-testid="panel-skipped"')
    expect(skipped).toContain('log store is loki')
    expect(skipped).not.toContain('No data')
    const trace = draw({ traceStore: 'tempo' })
    expect(trace).toContain('data-testid="panel-trace-not-found"')
    expect(trace).toContain('This trace is not in tempo')
    expect(trace).not.toContain('No data')
    expect(draw({})).toContain('No data')
  })

  it('has a button to see the queries on an empty panel', () => {
    const read = { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel: { kind: 'timeseries' }, read, onQueries: () => {} })))
    expect(html).toContain('data-testid="panel-no-data">No data')
    expect(html).toContain('data-testid="panel-notice-queries"')
  })
})

describe('the variables bar', () => {
  it('draws a date variable as a date input holding its day, not as a choice list', () => {
    const date = { name: 'day', label: 'Day', kind: 'date', hide: 0, multi: false, includeAll: false, options: [], value: ['2026-12-03'], text: ['2026-12-03'], day: '2026-12-03' }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(VariablesBar, { variables: [date], onChange: () => {} })))
    expect(html).toContain('placeholder="YYYY-MM-DD"')
    expect(html).toContain('value="2026-12-03"')
    expect(html).toContain('data-testid="dashboard-variable-day"')
  })
})

describe('a stat panel and the threshold states', () => {
  const frame = (name: string, values: (number | null)[]): Frame => ({ refId: 'A', name, labels: { __name__: 'm' }, times: values.map((_, i) => 1_000 + i * 30), values })
  const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
  const panel: Panel = { kind: 'stat', fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-warn', value: 80 }, { color: 'state-crit', value: 95 }] } } }
  const draw = (p: Panel, res: PanelResult) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(StatPanel as ComponentType<PanelProps>, { panel: p, title: '', result: res, fromMs: 0, toMs: 1 })))

  it('counts the values by state in the words of the tint', () => {
    expect(statStates(panel, result([frame('a', [1, 50]), frame('b', [1, 90]), frame('c', [1, 99]), frame('d', [1, 60])]))).toEqual({ ok: 2, warning: 1, critical: 1 })
  })

  it('colours the figure by the state and fills no box, unless the colour mode asks for the background', () => {
    const crit = draw(panel, result([frame('a', [1, 99])]))
    expect(crit).toContain('color:var(--color-state-crit)')
    expect(crit).not.toContain('style="background:')
    // only the number takes the colour: the unit stays in ink, and the line is opaque over its faint area
    expect(crit.split('color:var(--color-state-crit)')).toHaveLength(2)
    expect(crit).toContain('style="color:var(--color-state-crit)" data-testid="stat-number" title=')
    expect(crit).toContain('style="stroke:var(--color-state-crit)"')
    // the sparkline stays faint behind the number
    expect(crit).toContain('color-mix(in srgb, var(--color-state-crit) 12%, transparent)')
    // no thresholds: the default's base step, green, whatever the value
    const plain = draw({ kind: 'stat' }, result([frame('a', [1, 99])]))
    expect(plain).toContain('color:var(--color-state-ok)')
    expect(plain).toContain('data-token="state-ok"')
    const own = draw({ kind: 'stat', fieldDefaults: { color: { mode: 'fixed', token: 'series-3' } } }, result([frame('a', [1, 99])]))
    expect(own).not.toContain('style="background:')
    expect(own).toContain('data-token="series-3"')
    const fill = draw({ ...panel, options: { colorMode: 'background' } }, result([frame('a', [1, 99])]))
    expect(fill).toContain('style="background:color-mix(in srgb, var(--color-state-crit) 22%, transparent)')
    expect(fill).not.toContain('color:var(--color-state-crit)')
    const none = draw({ ...panel, options: { colorMode: 'none' } }, result([frame('a', [1, 99])]))
    expect(none).not.toContain('style="background:')
    expect(none).not.toContain('color:var(--color-state-crit)')
  })

  it('draws the sparkline as an area under its line', () => {
    const html = draw(panel, result([frame('a', [1, 5, 3])]))
    expect(html).toContain('<polygon')
    expect(html).toContain('<polyline')
  })

  it('tells the floating chat the states the tiles are read with', () => {
    // percentage steps with no Min or Max: the tiles share the range of all the series
    const steps = [{ color: 'state-ok', value: null }, { color: 'state-warn', value: 50 }, { color: 'state-crit', value: 90 }]
    const percentage: Panel = { kind: 'stat', fieldDefaults: { thresholds: { mode: 'percentage', steps } } }
    const res = result([frame('a', [10]), frame('b', [60]), frame('c', [100])])
    const heard: Record<string, number> = {}
    for (const [, word] of draw(percentage, res).matchAll(/State: (\w+)\./g)) heard[word] = (heard[word] ?? 0) + 1
    expect(heard).toEqual({ ok: 1, warning: 1, critical: 1 })
    expect(statStates(percentage, res)).toEqual(heard)
  })

  it('tells the floating chat no state of a stat that names no thresholds, though its tiles are green', () => {
    const res = result([frame('a', [10]), frame('b', [60])])
    for (const p of [{ kind: 'stat' }, { kind: 'stat', fieldDefaults: { thresholds: { steps: [] } } }] as Panel[]) {
      expect(draw(p, res)).toContain('State: ok.')
      expect(statStates(p, res)).toEqual({})
    }
    // a value mapping that names a state is one someone gave
    const mapped = { kind: 'stat', fieldDefaults: { mappings: [{ type: 'value', options: { '10': { color: 'red' } } }] } } as unknown as Panel
    expect(statStates(mapped, res)).toEqual({ critical: 1 })
  })

  it('tells the floating chat the stat\'s states and not its value', () => {
    const states = statStates(panel, result([frame('a', [1, 99])]))
    expect(JSON.stringify(states)).toBe('{"critical":1}')
  })
})

describe('the view draws no browser form control', () => {
  const root = join(__dirname)
  const files = ['DashboardViewPage.tsx', 'ChoicePicker.tsx', 'VariablesBar.tsx', 'PanelFrame.tsx', 'TimeRangePicker.tsx', 'RefreshControls.tsx', 'readIssues.tsx',
    'panels/StatPanel.tsx', 'panels/TimeseriesPanel.tsx', 'panels/GaugePanel.tsx', 'panels/BarGaugePanel.tsx', 'panels/TablePanel.tsx', 'panels/LogsPanel.tsx', 'panels/TextPanel.tsx', 'panels/TracesPanel.tsx']

  it.each(files)('%s has no select, checkbox, radio or file input', (file) => {
    const text = readFileSync(join(root, file), 'utf8')
    expect(text).not.toMatch(/<select[\s>]/)
    expect(text).not.toMatch(/type=\{?\s*['"]?(checkbox|radio|file)/)
    expect(text).not.toMatch(/type=\{multi \?/)
  })

  // read as written and with each role named as its step
  const OLD = /text-\[11px\]|\btext-t1\b|text-slate-(200|300)|slate-900\/95|hover:bg-bg-neutral-weak-pressed/
  const broken = (text: string) => OLD.test(text) || OLD.test(withSteps(text))

  it('finds the small text and the pale text under both their old and new names', () => {
    expect(rolesRead).toBeGreaterThan(0)
    expect(['text-[11px]', 'text-t1', 'text-slate-300', 'hover:bg-bg-neutral-weak-pressed'].map((c) => broken(`<i className="${c}" />`))).toEqual([true, true, true, true])
    expect(broken('<i className="text-xs text-fg-neutral-muted" />')).toBe(false)
  })

  it('keeps the DESIGN rules the sweep fixed (no 11px, no slate-200 or 300 text, no half-clear tooltip ground, no btn-row on a page action)', () => {
    for (const file of ['DashboardViewPage.tsx', 'ChoicePicker.tsx', 'TimeRangePicker.tsx', 'RefreshControls.tsx', 'panels/StatPanel.tsx', 'panels/TimeseriesPanel.tsx']) {
      const text = readFileSync(join(root, file), 'utf8')
      expect(broken(text), file).toBe(false)
    }
    // the height of a button in a table's row, by its class or by the part's size
    const ROW_HEIGHT = /\bbtn-row\b|<(?:ActionButton|LinkButton|LinkActionButton|IconButton|ToggleButton)\b[^>]*\ssize="xsmall"/
    expect(readFileSync(join(root, 'DashboardViewPage.tsx'), 'utf8')).not.toMatch(ROW_HEIGHT)
    expect(['className="btn btn-secondary btn-row"', '<ActionButton variant="secondary" size="xsmall">'].map((s) => ROW_HEIGHT.test(s))).toEqual([true, true])
  })
})
