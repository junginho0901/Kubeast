import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('./screenHooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./screenHooks')>()
  // the panel is on the screen, measured, and its tab is shown
  return { ...actual, useNearScreen: () => [{ current: null }, true], useWidth: () => [{ current: null }, 600], usePageVisible: () => true }
})

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import PanelFrame from './PanelFrame'
import VariablesBar from './VariablesBar'
import { panelRequests, type PanelRequest } from './queries'
import { resolveVariables, toScope, type ResolvedVariable, type VariableQueryRequest } from './variableState'
import type { Panel, Variable } from './model'

// A textbox's value from the address that stands outside every quoted string of a query is taken only as a number
// (hex too), a duration as PromQL and LogQL write it, or a name that starts with a letter or _ (colons after it). Any other
// value sends no query: a panel says which query and which variable in its notes, and a query variable keeps its saved
// value and says why above the panels.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const pod: Variable = { name: 'pod', kind: 'textbox', current: { text: '5', value: '5' } }

const asked: VariableQueryRequest[] = []
const opened = (given: string, more: Variable[] = []): Promise<ResolvedVariable[]> => resolveVariables([pod, ...more], {
  fromMs: FROM, toMs: TO, clusters: [], scopeCluster: 'kind-a', selectedCluster: 'kind-a', selections: { pod: [given] },
}, async (req) => {
  asked.push(req)
  return ['api', 'web']
})

beforeEach(() => {
  asked.length = 0
  for (const f of Object.values(api)) f.mockReset()
})

describe('a panel query with a textbox value outside its strings', () => {
  const frameOf = (panel: Panel, vars: ResolvedVariable[]) => renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(I18nextProvider, { i18n },
        createElement(PanelFrame, {
          name: 'p1', panel, title: 'Top pods',
          ctx: { cluster: 'kind-a', fromMs: FROM, toMs: TO, scope: { variables: toScope(vars, true), fromMs: FROM, toMs: TO } },
        }))))

  it('is not sent, and the panel says which query and which variable', async () => {
    const html = frameOf({ kind: 'timeseries', title: 'Top pods', queries: [{ refId: 'A', expr: 'topk($pod, up)' }] }, await opened('5) or vector(1'))
    expect(html).toContain('Query A was not sent: the value of $pod stands outside a quoted string, where only a number, a duration or a name is taken.')
    expect(Object.values(api).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0])
  })

  it('says nothing of it for a number', async () => {
    const html = frameOf({ kind: 'timeseries', title: 'Top pods', queries: [{ refId: 'A', expr: 'topk($pod, up)' }] }, await opened('5'))
    expect(html).not.toContain('was not sent')
  })
})

describe('a query variable with a textbox value outside its strings', () => {
  const by: Variable = { name: 'top', kind: 'query', store: 'prometheus', query: { fn: 'query_result', expr: 'topk($pod, up)' }, current: { text: 'web', value: 'web' } }

  it('sends no query, keeps its saved value and says why', async () => {
    const vars = await opened('x"} or vector(1) or up{pod="', [by])
    expect(asked).toEqual([])
    const top = vars.find((v) => v.name === 'top') as ResolvedVariable
    expect([top.refused, top.value, top.error]).toEqual(['pod', ['web'], undefined])
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(VariablesBar, { variables: vars, onChange: vi.fn() })))
    expect(html).toContain('top: its query was not sent, since the value of $pod stands outside a quoted string, where only a number, a duration or a name is taken. The value in the address, or else the saved one, stays.')
  })

  it('sends its query with a plain name or a number written in', async () => {
    await opened('3', [by])
    expect(asked.map((r) => r.expr)).toEqual(['topk(3, up)'])
  })

  it('sends its query with a duration or a recording rule name written in, and none with a near miss', async () => {
    const over = (expr: string): Variable => ({ name: 'over', kind: 'query', store: 'prometheus', query: { fn: 'query_result', expr }, current: { text: 'web', value: 'web' } })
    await opened('5m', [over('max_over_time(up[$pod])')])
    await opened('job:rate5m', [over('max_over_time($pod[1h])')])
    expect(asked.map((r) => r.expr)).toEqual(['max_over_time(up[5m])', 'max_over_time(job:rate5m[1h])'])
    asked.length = 0
    const vars = await opened('5m)', [over('max_over_time(up[$pod])')])
    expect(asked).toEqual([])
    expect(vars.find((v) => v.name === 'over')?.refused).toBe('pod')
  })
})

// The requests a panel of one query makes with var-pod=<given> in the address.
async function requests(expr: string, given: string, store?: 'loki'): Promise<PanelRequest[]> {
  const vars = await opened(given)
  const panel: Panel = { kind: store ? 'logs' : 'timeseries', queries: [{ refId: 'A', expr, ...(store ? { store } : {}) }] }
  return panelRequests(panel, { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: toScope(vars, true), fromMs: FROM, toMs: TO } })
}

describe('the values a textbox may take outside the strings of a query', () => {
  // [query, value, the query as sent, store]
  const taken: [string, string, string, 'loki'?][] = [
    // a duration: one or more digits and a unit, each of ms, s, m, h, d, w, y
    ['rate(http_requests_total[$pod])', '5m', 'rate(http_requests_total[5m])'],
    ['rate(http_requests_total[$pod])', '250ms', 'rate(http_requests_total[250ms])'],
    ['rate(http_requests_total[$pod])', '90s', 'rate(http_requests_total[90s])'],
    ['rate(http_requests_total[$pod])', '1h30m', 'rate(http_requests_total[1h30m])'],
    ['avg_over_time(up[$pod])', '2d', 'avg_over_time(up[2d])'],
    ['avg_over_time(up[$pod])', '1w', 'avg_over_time(up[1w])'],
    ['avg_over_time(up[$pod])', '1y', 'avg_over_time(up[1y])'],
    ['avg_over_time(up[$pod])', '1y2w3d4h5m6s7ms', 'avg_over_time(up[1y2w3d4h5m6s7ms])'],
    ['up offset $pod', '10m', 'up offset 10m'],
    ['{app="web"} | logfmt | took > $pod', '250ms', '{app="web"} | logfmt | took > 250ms', 'loki'],
    // a name that starts with a letter or _: a recording rule's colons, a label name
    ['$pod > 0', 'job:rate5m', 'job:rate5m > 0'],
    ['rate($pod[1h])', 'job:rate5m', 'rate(job:rate5m[1h])'],
    ['sum(rate($pod[5m]))', 'instance:node_cpu:ratio', 'sum(rate(instance:node_cpu:ratio[5m]))'],
    ['$pod > 0', '_tmp:up', '_tmp:up > 0'],
    ['sum by ($pod) (up)', 'kube_pod', 'sum by (kube_pod) (up)'],
    // a hex number
    ['up > $pod', '0xff', 'up > 0xff'],
    ['topk($pod, up)', '0x1F', 'topk(0x1F, up)'],
    // a number, as before
    ['topk($pod, up)', '5', 'topk(5, up)'],
    ['up > $pod', '-2.5e3', 'up > -2.5e3'],
    ['{app="web"} | json | latency > $pod', '0.25', '{app="web"} | json | latency > 0.25', 'loki'],
  ]
  it.each(taken)('%s with %s goes as %s', async (expr, given, sent, store) => {
    const [r] = await requests(expr, given, store)
    expect(r).toMatchObject({ kind: store === 'loki' ? 'logs' : 'prometheus', expr: sent })
  })

  // [query, value, store]
  const refused: [string, string, 'loki'?][] = [
    // near misses of the forms taken
    ['rate(http_requests_total[$pod])', '5m)'],
    ['$pod > 0', 'job:rate5m{'],
    ['up > $pod', '0x'],
    ['rate(http_requests_total[$pod])', '1h 5m'],
    ['rate(http_requests_total[$pod])', '5m;'],
    ['sum by ($pod) (up)', 'a b'],
    ['rate(http_requests_total[$pod])', '5m:1m'],
    ['rate(http_requests_total[$pod])', '5mm'],
    ['rate(http_requests_total[$pod])', '-5m'],
    ['up > $pod', '0xfg'],
    ['$pod > 0', 'job:rate5m{job="a"}'],
    ['$pod > 0', 'node.cpu'],
    ['{app="web"} | logfmt | took > $pod', '250ms | line_format "x"', 'loki'],
    // a name that starts with a colon: after a range's duration it would make the range a subquery
    ['rate(http_requests_total[1h$pod])', ':5m'],
    ['max_over_time(up[30m$pod])', ':1m'],
    ['$pod', ':node_memory:sum'],
    // what was refused before is refused still
    ['topk($pod, up)', 'x"} or vector(1) or up{pod="'],
    ['topk($pod, up)', '5) or vector(1'],
    ['topk($pod, up)', ''],
    ['sum by ($pod) (up)', 'pod) (up) or vector(1'],
    ['up > $pod', '1+1'],
    ['$pod > 0', 'a-b'],
    ['$pod > 0', 'up, up'],
    ['$pod > 0', 'up\nor vector(1)'],
    ['$pod > 0', "'up'"],
    ['{app="web"} | json | latency > $pod', '5 | line_format "session expired"', 'loki'],
  ]
  it.each(refused)('%s with %j sends no query', async (expr, given, store) => {
    expect(await requests(expr, given, store)).toEqual([
      { kind: 'skipped', refId: 'A', reason: 'textboxValue', store: store ?? 'prometheus', variable: 'pod' },
    ])
  })
})
