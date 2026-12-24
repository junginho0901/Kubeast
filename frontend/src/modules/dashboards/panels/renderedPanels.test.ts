import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { PanelProps } from './common'
import TimeseriesPanel from './TimeseriesPanel'
import { legendCursorColumn, legendFitsRight, legendValueAt } from './timeseries'
import TablePanel from './TablePanel'
import LogsPanel from './LogsPanel'
import BarGaugePanel from './BarGaugePanel'
import GaugePanel from './GaugePanel'

// What the panels draw from the options that change the drawing: each option is read in the panel itself, so a test of the
// pure functions alone would pass with the panel not asking for them. The panels are drawn to markup (react-dom/server).

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: object, extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...res } as never, fromMs: 0, toMs: 1, ...extra })))))
const count = (html: string, part: string) => html.split(part).length - 1
const frame = (labels: Record<string, string>, v: number) => ({ refId: 'A', name: 'm', labels, times: [1, 2], values: [0, v] })
const all = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1])

describe('the table', () => {
  const rows = [frame({ pod: 'a', code: '200' }, 10), frame({ pod: 'b', code: '503' }, 20), frame({ pod: 'c', code: '404' }, 30), frame({ pod: 'd', code: '301' }, 40), frame({ pod: 'e', code: 'x' }, 50)]
  const panel: Panel = {
    kind: 'table',
    queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
    fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 25, color: 'state-crit' }] } },
    options: { pageSize: 2, footer: { show: true, reducer: ['sum'] } },
    ext: { 'fieldConfig.defaults.custom': { filterable: true, cellOptions: { type: 'gauge' } } },
  }

  it('cuts the rows to a page, with a pager, a filter box for each column and a footer of the calculation', () => {
    const html = draw(TablePanel, panel, { frames: rows })
    expect(count(html, 'data-testid="table-panel-row"')).toBe(2)
    expect(count(html, 'table-panel-pager')).toBeGreaterThan(0)
    expect(count(html, 'table-panel-filter')).toBe(3)
    expect(count(html, 'table-panel-footer')).toBeGreaterThan(0)
    expect(html).toContain('150')
  })

  it('draws every row, and no footer, without the options', () => {
    const html = draw(TablePanel, { ...panel, options: {}, ext: {} }, { frames: rows })
    expect(count(html, 'data-testid="table-panel-row"')).toBe(5)
    expect(count(html, 'table-panel-footer')).toBe(0)
    expect(count(html, 'table-panel-filter')).toBe(0)
  })

  it('writes the class of an HTTP status in a label column as its badge', () => {
    const html = draw(TablePanel, { ...panel, options: {} }, { frames: rows })
    expect(all(html, /data-class="([^"]+)"/g)).toEqual(['2xx', '5xx', '4xx', '3xx'])
  })

  it('measures a bar over the column\'s own values when no min or max is set', () => {
    const big = draw(TablePanel, { ...panel, options: {}, fieldDefaults: { unit: 'bytes', thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }] } } }, { frames: [frame({ pod: 'a' }, 2_000_000), frame({ pod: 'b' }, 500_000_000)] })
    const shares = all(big, /data-share="([^"]+)"/g).map(Number)
    expect(shares).toHaveLength(2)
    expect(shares[0]).toBeLessThan(0.05)
    expect(shares[1]).toBeCloseTo(1)
  })

  describe('a row that sets a variable', () => {
    const twoRows = [frame({ pod: 'a' }, 10), frame({ pod: 'b' }, 20)]
    const picks: Panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } } }
    const env = (over: object = {}) => ({ rowEnv: { write: (s: string) => s, choose: () => {}, current: () => ['b'], variableNames: ['pick'], ...over } })

    it('draws the column\'s cells as buttons, the one holding the variable\'s value pressed', () => {
      const html = draw(TablePanel, picks, { frames: twoRows }, env())
      expect(count(html, 'data-testid="table-row-select"')).toBe(2)
      expect(all(html, /aria-pressed="(true|false)"/g)).toEqual(['false', 'true'])
      expect(html).toContain('Set pick to a')
    })

    it('draws plain cells while the dashboard is edited, when the variable is not the dashboard\'s and in a preview', () => {
      expect(count(draw(TablePanel, picks, { frames: twoRows }, env({ choose: undefined })), 'table-row-select')).toBe(0)
      expect(count(draw(TablePanel, picks, { frames: twoRows }, env({ variableNames: ['other'] })), 'table-row-select')).toBe(0)
      expect(count(draw(TablePanel, picks, { frames: twoRows }), 'table-row-select')).toBe(0)
    })

    it('adds one narrow menu column for the links of a row, and no chip or link text in the row', () => {
      const linked: Panel = { ...picks, ext: {}, fieldDefaults: { links: [{ title: 'go', url: 'https://example.com/p?x=${__field.labels.pod}' }] } }
      const html = draw(TablePanel, linked, { frames: twoRows }, { ...env(), cluster: 'c1' })
      expect(count(html, 'data-testid="table-row-menu"')).toBe(2)
      expect(count(html, 'table-row-extras')).toBe(0)
      expect(count(html, '<th ')).toBe(3)
      expect(html).not.toContain('example.com')
      // no link, no column
      expect(count(draw(TablePanel, { ...linked, fieldDefaults: {} }, { frames: twoRows }, { ...env(), cluster: 'c1' }), '<th ')).toBe(2)
    })

    it('draws no cell of links or chips where the person holds no grant to open any', () => {
      const linked: Panel = { ...picks, fieldDefaults: { links: [{ title: 'go', url: '/explore?cluster=c1&q=${__field.labels.pod}' }] } }
      expect(count(draw(TablePanel, linked, { frames: [frame({ pod: 'a', namespace: 'apps' }, 1)] }, env({ choose: undefined })), 'table-row-link')).toBe(0)
      expect(count(draw(TablePanel, linked, { frames: [frame({ pod: 'a', namespace: 'apps' }, 1)] }, { ...env({ choose: undefined }), cluster: 'c1' }), 'table-row-chip')).toBe(0)
    })
  })
})

describe('the logs panel', () => {
  const line = (ts: string, text: string) => ({ ts, line: text, namespace: 'ns', pod: 'p', container: 'c' })
  const logs = [line('2026-12-09T10:00:03Z', 'GET /a 200 12ms'), line('2026-12-09T10:00:02Z', 'GET /a 200 15ms'), line('2026-12-09T10:00:01Z', 'level=error boom')]

  it('folds repeated lines with their count, shows the labels and marks the level of each line', () => {
    const html = draw(LogsPanel, { kind: 'logs', options: { dedupStrategy: 'numbers', showLabels: true } }, { logs })
    expect(count(html, 'data-testid="logs-panel-line"')).toBe(2)
    expect(count(html, 'logs-panel-count')).toBe(1)
    expect(count(html, 'logs-panel-labels')).toBe(2)
    expect(all(html, /data-level="([^"]+)"/g)).toEqual(['other', 'error'])
  })

  it('leaves the lines as they are without the options', () => {
    const html = draw(LogsPanel, { kind: 'logs' }, { logs })
    expect(count(html, 'data-testid="logs-panel-line"')).toBe(3)
    expect(count(html, 'logs-panel-count')).toBe(0)
    expect(count(html, 'logs-panel-labels')).toBe(0)
  })

  it('marks the line an address names, and a folded line in the row that stands for it', () => {
    const plain = draw(LogsPanel, { kind: 'logs' }, { logs }, { focusLine: '2026-12-09T10:00:01Z' })
    expect(all(plain, /data-marked="([^"]+)"/g)).toEqual(['false', 'false', 'true'])
    const folded = draw(LogsPanel, { kind: 'logs', options: { dedupStrategy: 'numbers' } }, { logs }, { focusLine: '2026-12-09T10:00:02Z' })
    expect(all(folded, /data-marked="([^"]+)"/g)).toEqual(['true', 'false'])
  })

  it('with wrapping on, lets a line wrap its fixed parts onto a row of their own so the text keeps a width of its own', () => {
    // the time, level, labels, count and buttons never shrink; a text with no width of its own was cut to a letter wide
    // (12-10 demo: wrap + a folded count). The text asks for a least width and a line may wrap; unwrapped lines stay one row.
    const wrapped = draw(LogsPanel, { kind: 'logs', options: { wrapLogMessage: true, dedupStrategy: 'numbers', showLabels: true, showTime: true } }, { logs })
    const li = wrapped.match(/<li[^>]*data-testid="logs-panel-line"/)?.[0] ?? ''
    expect(li).toContain('flex-wrap')
    expect(wrapped).toMatch(/<span class="[^"]*min-w-\[\d+ch\][^"]*flex-1[^"]*whitespace-pre-wrap/)
    const plain = draw(LogsPanel, { kind: 'logs', options: { showTime: true } }, { logs })
    expect(plain.match(/<li[^>]*data-testid="logs-panel-line"/)?.[0]).not.toContain('flex-wrap')
    expect(plain).toContain('truncate')
  })

  it('without wrapping, keeps the text a least width and cuts a long label short with its whole text on hover', () => {
    // 12-10 judge: in a 520px panel the time, the labels (311px) and the count left the text 0px and cut the count
    const html = draw(LogsPanel, { kind: 'logs', options: { dedupStrategy: 'numbers', showLabels: true, showTime: true } }, { logs })
    expect(html).toMatch(/<span class="[^"]*min-w-0[^"]*flex-\[1_1_16ch\][^"]*truncate[^"]*" title="GET/)
    const label = html.match(/<span class="([^"]*)"[^>]*data-testid="logs-panel-labels"/)?.[1] ?? ''
    expect(label).toContain('truncate')
    expect(label).not.toContain('shrink-0')
    expect(html).toMatch(/title="ns\/p\/c"[^>]*data-testid="logs-panel-labels"/)
    // the count keeps its whole text
    expect(html).toMatch(/<span class="[^"]*shrink-0[^"]*" data-testid="logs-panel-count"/)
  })

  it('gives each line a menu button only where a link can be made, and draws no link or copy button in the line itself', () => {
    const withLink = draw(LogsPanel, { kind: 'logs' }, { logs }, { lineLink: (ts) => `https://x/?logline=${ts}` })
    expect(count(withLink, 'logs-panel-line-menu')).toBe(3)
    expect(count(withLink, 'logs-panel-copy')).toBe(0)
    expect(withLink).toContain('aria-haspopup="menu"')
    expect(count(draw(LogsPanel, { kind: 'logs' }, { logs }), 'logs-panel-line-menu')).toBe(0)
  })
})

describe('the time series legend and the bar gauge', () => {
  const series = [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [1, 3] }, { refId: 'A', name: 'b', labels: {}, times: [1, 2], values: [2, 4] }]

  it('adds a column for each calculation of a legend table, with the values it makes', () => {
    const html = draw(TimeseriesPanel, { kind: 'timeseries', options: { legend: { showLegend: true, displayMode: 'table', calcs: ['max', 'mean'] } } }, { frames: series })
    expect(all(html, /data-testid="timeseries-legend-value">([^<]*)</g)).toEqual(['3', '2', '4', '3'])
  })

  it('keeps the plot most of the width when the legend table stands on the right', () => {
    // 12-10 demo: a table with last, max and mean on the right of a 12-column panel left the plot about 100px
    const right = draw(TimeseriesPanel, { kind: 'timeseries', options: { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['last', 'max', 'mean'] } } }, { frames: series })
    // the legend takes 45% (up to 55% where its value columns need more) and does not shrink; the plot takes what is left
    const most = 'max(45%, min(55%, calc(8ch + 10.95rem)))'
    expect(right).toMatch(/<div class="dash-plot [^"]*min-w-0 flex-1[^"]*" role="group"/)
    expect(right).toContain(`style="width:min(${most}, calc(8ch + 10.95rem));max-width:${most}"`)
    expect(right).toMatch(/<div class="[^"]*shrink-0[^"]*" style="width:min\(/)
    // the scroll box is reached by keyboard and shows its focus inside itself
    expect(right).toMatch(/<div class="[^"]*focus-visible:-outline-offset-2[^"]*" style="[^"]*" role="group" aria-label="Series" tabindex="0" data-testid="timeseries-legend"/)
    // as wide as its longest name (a name up to 24ch) and its value columns, 45% of the panel at most (K2: a name cell
    // that holds no more than the rest left every name cut to a few letters; K3: 12ch a column was far more than a
    // short value takes; K4: a column of a fixed 3.5rem let a 10-digit value run into the next column)
    expect(right).toContain('<col class="font-mono" style="width:calc(7ch + 0.5rem)"/>')
    const long = series.map((s) => ({ ...s, name: 'n'.repeat(40) }))
    const wide = draw(TimeseriesPanel, { kind: 'timeseries', options: { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['last', 'max', 'mean'] } } }, { frames: long })
    expect(wide).toContain('style="width:min(max(45%, min(55%, calc(16ch + 10.95rem))), calc(27ch + 10.95rem));')
    // a column is as wide as its longest value (7 to 14 characters), and a value past that is cut with its whole text in title
    const big = [{ refId: 'A', name: 'x', labels: {}, times: [1, 2], values: [4_000_000_000, 4_499_786_802] }, { refId: 'A', name: 'y', labels: {}, times: [1, 2], values: [1, Number('123456789012345678')] }]
    const raw = draw(TimeseriesPanel, { kind: 'timeseries', options: { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['last'] } } }, { frames: big })
    expect(raw).toContain('<col class="font-mono" style="width:calc(14ch + 0.5rem)"/>')
    expect(raw).toMatch(/title="[^"]{15,}" data-testid="timeseries-legend-value"/)
    const tenDigits = draw(TimeseriesPanel, { kind: 'timeseries', options: { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['last'] } } }, { frames: [big[0]] })
    expect(tenDigits).toContain('<col class="font-mono" style="width:calc(10ch + 0.5rem)"/>')
    // the series name is the column that gives way (a cell that takes the rest and holds no more than that), so the
    // value columns are not left behind a horizontal scroll (judge, 530px panel with three calculations)
    expect(right).toMatch(/<td class="[^"]*w-full[^"]*max-w-0[^"]*"><div class="flex min-w-0 max-w-full items-center"><span[^>]*><span[^>]*><\/span><\/span><button/)
    const bottom = draw(TimeseriesPanel, { kind: 'timeseries', options: { legend: { showLegend: true, displayMode: 'table', calcs: ['last'] } } }, { frames: series })
    expect(bottom).not.toContain('min-w-[45%]')
  })

  it('keeps the legend table in its box, the name column wide enough and the headers on one line (12-13 sweep D1-D5)', () => {
    const opt = { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['lastNotNull', 'max'] } }
    const html = draw(TimeseriesPanel, { kind: 'timeseries', options: opt }, { frames: series })
    // the name column keeps at least 8ch, the table at least that and its value columns
    expect(html).toMatch(/<td class="[^"]*min-w-\[8ch\][^"]*"><div class="flex min-w-0 max-w-full items-center"><span[^>]*><span[^>]*><\/span><\/span><button/)
    expect(html).toContain('min-width:calc(8ch + ')
    // headers: one line, the short label shown and the full name in the title
    expect(html).toMatch(/<th [^>]*whitespace-nowrap[^>]*title="Last \(not null\)"[^>]*><button[^>]*><span class="truncate">Last \*<\/span>/)
    // the columns are never narrower than their header (7 characters at least)
    expect(html).toContain('<col class="font-mono" style="width:calc(7ch + 0.5rem)"/>')
  })

  it('draws no list of links under or beside the plot: a ⋯ at the end of each legend row holds them, and the ⋯ column is counted in the legend width', () => {
    const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
    const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => ['b'], variableNames: ['pick'] }
    const html = draw(TimeseriesPanel, { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], fieldDefaults: { links: [link] }, options: { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['last'] } } }, { frames: [{ ...series[0], labels: { pod: 'a' } }] }, { cluster: 'c1', rowEnv } as never)
    const body = html.indexOf('data-testid="timeseries-body"')
    const legendAt = html.indexOf('data-testid="timeseries-legend"')
    expect(html).toMatch(/<div class="[^"]*flex-col[^"]*" data-testid="timeseries-panel"/)
    expect(html).toMatch(/<div class="flex min-h-0 min-w-0 flex-1 gap-2 flex-row" data-testid="timeseries-body"/)
    expect(body).toBeGreaterThan(-1)
    expect(legendAt).toBeGreaterThan(body)
    expect(html).not.toContain('timeseries-links')
    expect(html).not.toContain('table-row-extras')
    expect(count(html, 'data-testid="timeseries-row-menu"')).toBe(1)
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-label="Links for a"')
    // the legend's name is still the button that shows and hides the series
    expect(html).toContain('aria-pressed="true"')
    // 7ch for one calculation: 0.45 * 7 + 0.5 + 1.75rem for the ⋯ column
    expect(html).toContain('<col style="width:1.75rem"/>')
    // no link of the dashboard, no ⋯
    expect(count(draw(TimeseriesPanel, { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['last'] } } }, { frames: [series[0]] }, { cluster: 'c1', rowEnv } as never), 'timeseries-row-menu')).toBe(0)
  })

  it('moves a right legend below the plot where the plot would keep under 240px (N3: 298px panel, plot 126px)', () => {
    // three calculations of 7 characters: 10.95rem of values; the table's least is 8ch (56px) + 175px, so 480px with the plot and the gap
    expect(legendFitsRight(298, true, 10.95)).toBe(false)
    expect(legendFitsRight(479, true, 10.95)).toBe(false)
    expect(legendFitsRight(480, true, 10.95)).toBe(true)
    expect(legendFitsRight(1000, true, 10.95)).toBe(true)
    // the cursor's value takes the Last column's place (else the first) only while the cursor is on the plot
    expect(legendCursorColumn(['max', 'lastNotNull', 'mean'], true)).toBe(1)
    expect(legendCursorColumn(['max', 'mean'], true)).toBe(0)
    expect(legendCursorColumn(['max', 'lastNotNull'], false)).toBe(-1)
    expect(legendCursorColumn([], true)).toBe(-1)
    // a longer name (13 characters and the dot and gap: 16) needs 8 characters more before the legend stays right
    expect(legendFitsRight(480, true, 10.95, 16)).toBe(false)
    expect(legendFitsRight(536, true, 10.95, 16)).toBe(true)
    // a list legend takes 40%: the plot's 60% is 240px from 400px on
    expect(legendFitsRight(398, false, 0)).toBe(false)
    expect(legendFitsRight(408, false, 0)).toBe(true)
    // not measured yet: it stays
    expect(legendFitsRight(0, true, 10.95)).toBe(true)
  })

  it('draws a plain list legend with no calculation columns', () => {
    const html = draw(TimeseriesPanel, { kind: 'timeseries' }, { frames: series })
    expect(count(html, 'timeseries-legend-value')).toBe(0)
  })

  it('cuts a bar gauge into cells in lcd mode and draws it solid otherwise', () => {
    expect(all(draw(BarGaugePanel, { kind: 'bargauge', options: { displayMode: 'lcd' } }, { frames: [frame({ pod: 'a' }, 50)] }), /data-mode="([^"]+)"/g)).toEqual(['lcd'])
    expect(all(draw(BarGaugePanel, { kind: 'bargauge' }, { frames: [frame({ pod: 'a' }, 50)] }), /data-mode="([^"]+)"/g)).not.toContain('lcd')
  })

  it('keeps a bar gauge row at 16px at the least (it scrolls past that) and at 40px at the most', () => {
    const html = draw(BarGaugePanel, { kind: 'bargauge' }, { frames: [frame({ pod: 'a' }, 50)] })
    expect(html).toMatch(/<li[^>]*class="[^"]*\bmax-h-10\b[^"]*\bmin-h-4\b[^"]*"/)
    expect(html).not.toMatch(/<li[^>]*class="[^"]*\bmin-h-0\b/)
  })

  it('reads the series at the cursor\'s index, with its own unit, and a dash where it has none', () => {
    const series = [[1, 2, null], [10, 20, 30]]
    const fields = [{ unit: undefined, decimals: undefined }, { unit: undefined, decimals: undefined }]
    expect(legendValueAt(series, fields, 1, 0)).toBe('2')
    expect(legendValueAt(series, fields, 1, 1)).toBe('20')
    expect(legendValueAt(series, fields, 2, 0)).toBe('-')
    expect(legendValueAt(series, fields, null, 1)).toBe('-')
    expect(legendValueAt(series, [{ unit: 'percent', decimals: 0 }, fields[1]], 1, 0)).toContain('%')
  })

  it('draws the cells themselves in lcd mode, in the bar\'s colour, and a solid bar without them', () => {
    const lcd = draw(BarGaugePanel, { kind: 'bargauge', options: { displayMode: 'lcd' } }, { frames: [frame({ pod: 'a' }, 50)] })
    expect(lcd).toMatch(/repeating-linear-gradient\(90deg, var\(--color-[a-z0-9-]+\) 0 6px, transparent 6px 8px\)/)
    const basic = draw(BarGaugePanel, { kind: 'bargauge' }, { frames: [frame({ pod: 'a' }, 50)] })
    expect(basic).not.toContain('repeating-linear-gradient')
    expect(basic).toMatch(/background:var\(--color-[a-z0-9-]+\)/)
  })
})

describe('the gauge', () => {
  const gauge = (options: Record<string, unknown> = {}): Panel => ({ kind: 'gauge', fieldDefaults: { min: 0, max: 100 }, options })
  const one = { frames: [frame({}, 50)] }
  const arc = (html: string) => /<path [^>]*data-testid="gauge-arc"[^>]*>/.exec(html)?.[0] ?? ''
  const pathOf = (html: string) => /d="([^"]+)"/.exec(arc(html))?.[1] ?? ''

  it('draws the Arc style in its 240 degree box and the Circle style in a square one, filling from 12 o\'clock', () => {
    const arcHtml = draw(GaugePanel, gauge(), one)
    expect(arcHtml).toContain('viewBox="0 0 100 80"')
    expect(arcHtml).toContain('data-shape="gauge"')
    const ring = draw(GaugePanel, gauge({ shape: 'circle' }), one)
    expect(ring).toContain('viewBox="0 0 100 100"')
    expect(ring).toContain('data-shape="circle"')
    expect(pathOf(ring).startsWith('M 50.00 12.00 A')).toBe(true)
    // half of the scale is half of the ring: the value arc ends at the bottom, at 6 o'clock
    expect(pathOf(ring)).toMatch(/50\.0\d 88\.00$|50\.00 88\.00$|4\d\.\d+ 88\.00$/)
  })

  it('keeps the whole ring inside its box', () => {
    const ring = draw(GaugePanel, gauge({ shape: 'circle' }), { frames: [frame({}, 100)] })
    for (const m of ring.matchAll(/d="M ([\d.]+) ([\d.]+) A (\d+) \d+ \d [01] 1 ([\d.]+) ([\d.]+)"/g)) {
      const [x0, y0, r, x1, y1] = m.slice(1).map(Number)
      for (const v of [x0, y0, x1, y1]) expect(v).toBeGreaterThanOrEqual(0)
      for (const v of [x0, x1]) expect(v).toBeLessThanOrEqual(100)
      for (const v of [y0, y1]) expect(v).toBeLessThanOrEqual(100)
      expect(50 + r).toBeLessThanOrEqual(100)
    }
  })

  it('draws the value inside the same box as the ring and pulls nothing up by a margin, so the ring stays where its box puts it', () => {
    for (const options of [{}, { shape: 'circle' }]) {
      const html = draw(GaugePanel, gauge(options), one)
      const svg = /<svg[\s\S]*?<\/svg>/.exec(html)?.[0] ?? ''
      expect(svg).toContain('data-testid="gauge-text">50</text>')
      expect(html).not.toMatch(/class="[^"]*-m[tblr]-/)
      // the svg is hidden from a screen reader, so the shown value (unit and text values too) is read from a summary beside it
      expect(html.replace(svg, '')).toContain('data-testid="gauge-shown">50</span>')
      expect(html).toContain('title="50"')
    }
    const ring = /<text x="([\d.]+)" y="([\d.]+)"/.exec(draw(GaugePanel, gauge({ shape: 'circle' }), one))
    expect([ring?.[1], ring?.[2]]).toEqual(['50', '50'])
  })

  it('draws the bar at the share of its width the option gives', () => {
    expect(arc(draw(GaugePanel, gauge(), one))).toContain('stroke-width="8"')
    expect(arc(draw(GaugePanel, gauge({ barWidthFactor: 0.5 }), one))).toContain('stroke-width="4"')
  })
})
