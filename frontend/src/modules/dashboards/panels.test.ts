import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { Panel } from './model'
import type { Frame } from './queries'
import type { PanelProps, PanelResult } from './panels/common'
import TimeseriesPanel from './panels/TimeseriesPanel'
import StatPanel from './panels/StatPanel'
import GaugePanel from './panels/GaugePanel'
import BarGaugePanel from './panels/BarGaugePanel'
import TablePanel from './panels/TablePanel'
import LogsPanel from './panels/LogsPanel'
import TextPanel from './panels/TextPanel'
import PanelFrame from './PanelFrame'
import { plotOptions, customOf, legendOf } from './panels/timeseries'
import { arcPath, angleOf } from './panels/gauge'
import { sortRows, tableOf } from './panels/table'
import { interpolateText } from './variables'

// Each of the seven panel kinds the screens draw, from an answer as the queries give it: what it writes, in which
// theme token, and what a screen reader gets in place of a drawing.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, values: (number | null)[], labels: Record<string, string> = {}, refId = 'A'): Frame => ({
  refId, name, labels: { __name__: 'm', ...labels }, times: values.map((_, i) => 1_000 + i * 30), values,
})
const result = (frames: Frame[], extra: Partial<PanelResult> = {}): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false, ...extra })
const FROM = Date.UTC(2026, 11, 3, 0, 0, 0)
const TO = Date.UTC(2026, 11, 3, 6, 0, 0)

function draw(Kind: ComponentType<PanelProps>, panel: Panel, res: PanelResult, extra: Partial<PanelProps> = {}): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: panel.title ?? '', result: res, fromMs: FROM, toMs: TO, ...extra })))
}
const count = (html: string, s: string) => html.split(s).length - 1
const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])

describe('timeseries', () => {
  const panel: Panel = {
    kind: 'timeseries', title: 'Requests', fieldDefaults: { unit: 'bytes' },
    options: { legend: { showLegend: true, displayMode: 'list', placement: 'bottom' } },
    ext: { 'fieldConfig.defaults.custom': { lineWidth: 2, fillOpacity: 10, lineInterpolation: 'stepAfter' } },
  }
  const res = result([frame('api', [1024, 2048, null]), frame('web', [512, 1536, 3072])])

  it('says in words what the canvas draws, and gives the keyboard a way along it', () => {
    const html = draw(TimeseriesPanel, panel, res)
    expect(html).toContain('2 series from 2026-12-03')
    expect(html).toContain('Latest: api 2 KiB; web 3 KiB.')
    expect(html).toContain('Left and right arrows move along the time')
    expect(html).toMatch(/role="group" aria-label="Requests" aria-describedby="[^"]+" tabindex="0"/)
    expect(attr(html, 'aria-pressed')).toEqual(['true', 'true'])
    expect(count(html, 'data-testid="timeseries-legend"')).toBe(1)
  })

  it('shows the values as a table from the panel menu', () => {
    const html = draw(TimeseriesPanel, panel, res, { tableView: true })
    expect(html).toContain('data-testid="panel-series-table"')
    expect(html).not.toContain('timeseries-plot')
    expect(html).toMatch(/api<\/span><\/span><\/th><td[^>]*>2 KiB<\/td><td[^>]*>1 KiB<\/td><td[^>]*>2 KiB<\/td><td[^>]*>1.50 KiB<\/td>/)
  })

  it('gives uPlot each series in its token, a dash per series under forced colours, one cursor for the dashboard and the time zone', () => {
    const fields = res.frames.map((f, i) => ({ name: f.name, token: `series-${i + 1}`, unit: 'bytes' }))
    const base = { width: 400, height: 200, fields, colors: ['c1', 'c2'], fills: ['f1', 'f2'], axis: 'ax', grid: 'gr', custom: customOf(panel), hidden: new Set<number>([1]), fromSec: FROM / 1000, toSec: TO / 1000 }
    const opts = plotOptions({ ...base, forced: false, syncKey: 'dash-1', timezone: 'utc' })
    expect(opts.series.slice(1).map((s) => [s.stroke, s.fill, s.width, s.show, s.dash])).toEqual([['c1', 'f1', 2, true, undefined], ['c2', 'f2', 2, false, undefined]])
    expect([opts.cursor?.sync?.key, typeof opts.tzDate, opts.scales?.x]).toEqual(['dash-1', 'function', { time: true, min: FROM / 1000, max: TO / 1000 }])
    const values = opts.axes?.[1].values as (u: unknown, splits: number[]) => string[]
    expect(values(null, [0, 1024, 1536])).toEqual(['0 B', '1 KiB', '1.5 KiB'])
    const forced = plotOptions({ ...base, forced: true })
    expect(forced.series.slice(1).map((s) => [s.fill, s.dash])).toEqual([[undefined, []], [undefined, [6, 3]]])
    expect([forced.cursor?.sync, forced.tzDate]).toEqual([undefined, undefined])
    expect(legendOf({ kind: 'timeseries', options: { legend: { displayMode: 'hidden' } } }).show).toBe(false)
  })
})

describe('stat', () => {
  const panel: Panel = {
    kind: 'stat', title: 'Ready', fieldDefaults: { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'state-crit', value: null }, { color: 'state-ok', value: 0.5 }] } },
    options: { reduceOptions: { calcs: ['max'] }, colorMode: 'background', graphMode: 'area' },
  }

  it('reduces each series by the calc, colours it by its threshold step and keeps the value in the ink colour', () => {
    const html = draw(StatPanel, panel, result([frame('a', [0.75, 1, 0.5]), frame('b', [0.25, 0.125, null])]))
    expect(attr(html, 'data-calc')).toEqual(['max'])
    expect(attr(html, 'data-token')).toEqual(['state-ok', 'state-crit'])
    expect(html).toContain('>100<')
    expect(html).toContain('>25<')
    expect(count(html, '>%<')).toBe(2)
    expect(count(html, 'data-testid="stat-figure"')).toBe(2)
    expect(html).toContain('style="background:color-mix(in srgb, var(--color-state-ok) 22%, transparent)')
    expect(html).not.toContain('color:var(--color-state-ok)')
    expect(count(html, 'data-testid="stat-sparkline"')).toBe(2)
    expect(html).toContain('text-fg-neutral')
  })

  it('writes a value mapping and the field\'s no-value text', () => {
    const mapped: Panel = { kind: 'stat', fieldDefaults: { mappings: [{ type: 'value', options: { '1': { text: 'Up', color: 'green' } } }], noValue: 'gone' }, options: { graphMode: 'none' } }
    const html = draw(StatPanel, mapped, result([frame('a', [0, 1]), frame('b', [null])]))
    expect(html).toContain('>Up<')
    expect(html).toContain('>gone<')
    expect(attr(html, 'data-token')[0]).toBe('state-ok')
  })

  it('names a single series in auto mode only while the panel has no title', () => {
    const base: Panel = { kind: 'stat', options: { graphMode: 'none' } }
    expect(draw(StatPanel, base, result([frame('only-series', [1])]))).toContain('title="only-series"')
    expect(draw(StatPanel, { ...base, title: 'Up' }, result([frame('only-series', [1])]))).not.toContain('title="only-series"')
  })
})

describe('gauge', () => {
  it('draws the value on the arc between min and max, the threshold steps outside it, and writes the value', () => {
    const panel: Panel = { kind: 'gauge', fieldDefaults: { unit: 'percent', min: 0, max: 100, thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-warn', value: 80 }] } } }
    const html = draw(GaugePanel, panel, result([frame('cpu', [50, 85])]))
    expect(attr(html, 'data-token')).toEqual(['state-warn'])
    expect(html).toContain('85%')
    expect(html).toContain(`d="${arcPath(-120, angleOf(85, 0, 100))}"`)
    expect(count(html, 'var(--color-state-ok)')).toBe(1)
    expect(angleOf(150, 0, 100)).toBe(120)
    expect(html).toContain('aria-hidden="true"')
  })
})

describe('bar gauge', () => {
  it('draws a bar a series as long as its value between min and max, with its name and value written', () => {
    const panel: Panel = { kind: 'bargauge', fieldDefaults: { unit: 'none', min: 0, max: 200 } }
    const html = draw(BarGaugePanel, panel, result([frame('a', [50]), frame('b', [150]), frame('c', [null])]))
    expect(attr(html, 'data-percent')).toEqual(['25.0', '75.0', '0.0'])
    expect(attr(html, 'data-token')).toEqual(['series-1', 'series-2', 'series-3'])
    expect(html).toMatch(/>a<\/span>.*>50<\/span>/)
  })
})

describe('hidden summaries of the drawn panels', () => {
  const text = (html: string, id: string) => [...html.matchAll(new RegExp(`data-testid="${id}">([^<]*)<`, 'g'))].map((m) => m[1])
  const thresholds = { mode: 'absolute' as const, steps: [{ color: 'state-ok', value: null }, { color: 'state-warn', value: 80 }] }

  it('a stat says the range its sparkline draws and its threshold state', () => {
    const panel: Panel = { kind: 'stat', fieldDefaults: { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'state-crit', value: null }, { color: 'state-ok', value: 0.5 }] } }, options: { reduceOptions: { calcs: ['max'] }, graphMode: 'area' } }
    const html = draw(StatPanel, panel, result([frame('a', [0.75, 1, 0.5]), frame('b', [0.25, 0.125, 0.2])]))
    expect(text(html, 'stat-summary')).toEqual(['Range 50% to 100%. State: ok.', 'Range 12.5% to 25%. State: critical.'])
  })

  it('a stat with no sparkline gives its state alone', () => {
    const panel: Panel = { kind: 'stat', fieldDefaults: { thresholds }, options: { graphMode: 'none' } }
    expect(text(draw(StatPanel, panel, result([frame('a', [1, 90])])), 'stat-summary')).toEqual(['State: warning.'])
  })

  it('a fixed colour is no state: stat, gauge and bar gauge say none for it', () => {
    const fieldDefaults = { unit: 'percent', min: 0, max: 100, color: { mode: 'fixed' as const, token: 'state-crit' } }
    expect(text(draw(StatPanel, { kind: 'stat', fieldDefaults, options: { graphMode: 'none' } }, result([frame('a', [1, 90])])), 'stat-summary')).toEqual([''])
    expect(text(draw(GaugePanel, { kind: 'gauge', fieldDefaults }, result([frame('a', [50])])), 'gauge-summary')).toEqual(['50% of the scale 0% to 100%.'])
    expect(text(draw(BarGaugePanel, { kind: 'bargauge', fieldDefaults }, result([frame('a', [50])])), 'bargauge-summary')).toEqual(['50% of the scale 0% to 100%.'])
  })

  it('a value off the scale is held to 0% and 100%', () => {
    const panel: Panel = { kind: 'gauge', fieldDefaults: { unit: 'percent', min: 0, max: 100 } }
    expect(text(draw(GaugePanel, panel, result([frame('a', [150]), frame('b', [-20])])), 'gauge-summary')).toEqual(['100% of the scale 0% to 100%.', '0% of the scale 0% to 100%.'])
  })

  it('a gauge says its percent of the scale and its state', () => {
    const panel: Panel = { kind: 'gauge', fieldDefaults: { unit: 'percent', min: 0, max: 100, thresholds } }
    expect(text(draw(GaugePanel, panel, result([frame('cpu', [50, 85])])), 'gauge-summary')).toEqual(['85% of the scale 0% to 100%. State: warning.'])
  })

  it('a bar gauge says each bar\'s percent, and no state where the colour is a series\'', () => {
    const panel: Panel = { kind: 'bargauge', fieldDefaults: { unit: 'none', min: 0, max: 200 } }
    expect(text(draw(BarGaugePanel, panel, result([frame('a', [50]), frame('b', [150]), frame('c', [null])])), 'bargauge-summary')).toEqual(['25% of the scale 0 to 200.', '75% of the scale 0 to 200.', ''])
  })

  it('the words follow the language', async () => {
    const ko = i18next.createInstance()
    await ko.use(initReactI18next).init({ lng: 'ko', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    addDashboardsStrings(ko)
    const panel: Panel = { kind: 'gauge', fieldDefaults: { unit: 'percent', min: 0, max: 100, thresholds } }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n: ko }, createElement(GaugePanel, { panel, title: '', result: result([frame('cpu', [85])]), fromMs: FROM, toMs: TO })))
    expect(text(html, 'gauge-summary')).toEqual(['눈금 0%-100%에서 85%. 상태: 경고.'])
  })
})

describe('table', () => {
  const frames = [frame('x', [1, 5], { pod: 'b', ns: 'web' }), frame('y', [3, 2], { pod: 'a' }), frame('z', [7], { pod: 'c' }, 'B')]

  it('lists a row a series: its labels, then its last value, a column per query', () => {
    const t = tableOf({ kind: 'table', fieldDefaults: { unit: 'short' } }, frames)
    expect(t.columns.map((c) => c.label)).toEqual(['__name__', 'ns', 'pod', 'Value #A', 'Value #B'])
    expect(t.rows.map((r) => [r.cells['label:pod'], r.cells['label:ns'], r.cells['value:A'], r.cells['value:B']])).toEqual([['b', 'web', '5', '-'], ['a', '-', '2', '-'], ['c', '-', '-', '7']])
    expect(sortRows(t.rows, t.columns[3], true).map((r) => r.cells['label:pod'])).toEqual(['b', 'a', 'c'])
    expect(sortRows(t.rows, t.columns[2], false).map((r) => r.cells['label:pod'])).toEqual(['a', 'b', 'c'])
  })

  it('draws them with sortable headers that say how they sort', () => {
    const html = draw(TablePanel, { kind: 'table', title: 'Pods' }, result(frames))
    expect(count(html, 'data-testid="table-panel-row"')).toBe(3)
    expect(count(html, 'aria-sort="none"')).toBe(5)
    expect(html).toContain('<caption class="sr-only">Pods</caption>')
    expect(html).toContain('data-list-bounded')
  })
})

describe('logs', () => {
  const logs = [
    { ts: '2026-12-03T05:00:00Z', namespace: 'web', pod: 'a', container: 'c', line: 'older line' },
    { ts: '2026-12-03T05:30:00Z', namespace: 'web', pod: 'a', container: 'c', line: 'newer line' },
  ]

  it('lists the lines newest first with their time, or oldest first as sortOrder asks', () => {
    const html = draw(LogsPanel, { kind: 'logs', options: { showTime: true } }, result([], { logs }))
    expect(html.indexOf('newer line')).toBeLessThan(html.indexOf('older line'))
    expect(count(html, '<time')).toBe(2)
    const up = draw(LogsPanel, { kind: 'logs', options: { sortOrder: 'Ascending', wrapLogMessage: true } }, result([], { logs, logsTruncated: true }))
    expect(up.indexOf('older line')).toBeLessThan(up.indexOf('newer line'))
    expect(count(up, '<time')).toBe(0)
    expect(up).toContain('whitespace-pre-wrap')
    expect(up).toContain('Showing the newest 2 lines.')
  })
})

describe('text', () => {
  it('links an address a person wrote as letters in a text panel', () => {
    const html = draw(TextPanel, { kind: 'text', options: { mode: 'markdown', content: 'see www.a.example' } }, result([]))
    expect(html).toContain('href="http://www.a.example"')
  })

  it('draws Markdown with the variables written in, and nothing that acts from HTML or a script address', () => {
    const content = '**$ns** status\n\n<script>globalThis.hit = 1</script>\n\n<img src=x onerror="globalThis.hit=1">\n\n[run](javascript:alert(1)) [docs](https://example.test/d)'
    const scope = { variables: [{ name: 'ns', kind: 'custom', value: ['web'], text: ['web'], options: ['web'] }], fromMs: FROM, toMs: TO, interval: '', intervalMs: 0 }
    const html = draw(TextPanel, { kind: 'text', options: { mode: 'markdown', content } }, result([]), { writeText: (s) => interpolateText(s, scope) })
    expect(html).toContain('<strong>web</strong>')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('href="https://example.test/d"')
  })

  it('shows the HTML mode as text and the code mode as code', () => {
    const html = draw(TextPanel, { kind: 'text', options: { mode: 'html', content: '<b onclick="x()">bold</b>' } }, result([]))
    expect(html).toContain('HTML is shown as text')
    expect(html).toContain('&lt;b onclick=&quot;x()&quot;&gt;bold&lt;/b&gt;')
    expect(draw(TextPanel, { kind: 'text', options: { mode: 'code', content: 'a < b' } }, result([]))).toContain('data-mode="code"')
  })
})

describe('the panel frame', () => {
  const frameOf = (panel: Panel) => renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(I18nextProvider, { i18n },
        createElement(PanelFrame, {
          name: 'p1', panel, title: panel.title ?? '',
          ctx: { cluster: 'kind-a', fromMs: FROM, toMs: TO, scope: { variables: [], fromMs: FROM, toMs: TO } },
        }))))

  it('asks nothing before the panel comes near the screen and its width is known', () => {
    const html = frameOf({ kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] })
    expect(Object.values(api).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0])
    expect(html).toContain('data-testid="panel-waiting"')
    expect(html).toMatch(/aria-label="Menu of CPU"[^>]*aria-expanded="false"/)
  })

  it('says a kind the screens do not draw yet, and a Grafana plugin panel, in words', () => {
    expect(frameOf({ kind: 'news', title: 'H' })).toContain('news panels are not drawn yet.')
    expect(frameOf({ kind: 'unsupported', title: 'P', ext: { type: 'grafana-clock-panel' } })).toContain('Grafana plugin panel grafana-clock-panel')
  })

  it('says what of the panel is not run: its transformations and its repeat', () => {
    const html = frameOf({ kind: 'text', title: 'T', options: { content: 'x' }, transforms: [{ id: 'noSuchTransformation' }, { id: 'merge' }, { id: 'organize', disabled: true }], repeat: { variable: 'pod' } })
    expect(html).toContain('1 transformation not run yet.')
    expect(html).toContain('Repeated by pod in Grafana')
  })
})
