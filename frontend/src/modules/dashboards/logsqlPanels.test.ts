import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { addDashboardsStrings } from './strings'
import enModule from './locales/en.json'
import koModule from './locales/ko.json'
import { isLogsQLStats, LOGSQL_FIELD_NAME } from './logsql'
import { panelRequests, type PanelContext } from './queries'
import { interpolateLogsQL, type Scope, type ScopeVariable } from './variables'
import type { Panel } from './model'
import { applySuggestion, contextAt, languageWords } from './explore/completion'
import { completionSource } from './explore/source'
import { kindsFor, storesFor } from './explore/explorePanel'
import ExplorePage from './explore/ExplorePage'
import { storeChoices } from './explore/explorePanel'
import { backendOf } from './useLogStore'
import { resultOf } from './links/spanLinkResult'
import { exploreKindOf } from '@/utils/signalLinks'

// The VictoriaLogs (LogsQL) path of the screens: which queries draw numbers, how a variable is written in, the panels
// sent and the ones not sent, Explore's store and words, and the Loki install left as it was.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

// ---- how VictoriaLogs reads a quoted string (lib/logstorage/parser.go at v1.55.0, the lexer's `case '"', '`'` and
// `case '\''`: strconv.QuotedPrefix + strconv.Unquote for ", strconv.UnquoteChar(…, '\'') for '). In a "…" string \' is no
// escape, in a '…' string \" is none; both are modelled here as Go's rules give them.
function goUnquote(body: string, quote: '"' | "'"): string | null {
  let out = ''
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === quote || c === '\n') return null
    if (c !== '\\') {
      out += c
      continue
    }
    const e = body[++i]
    const simple: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' }
    if (e in simple) out += simple[e]
    else if (e === quote) out += quote
    else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(body.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(body.slice(i + 1, i + 5), 16))
      i += 4
    } else return null
  }
  return out
}

const FROM = Date.UTC(2026, 11, 8, 0, 0, 0)
const TO = FROM + 3_600_000
const variable = (name: string, value: string[], over: Partial<ScopeVariable> = {}): ScopeVariable => ({
  name, kind: 'custom', multi: value.length > 1, includeAll: false, value, text: value, options: value, ...over,
})
const scope = (...variables: ScopeVariable[]): Scope => ({ variables, fromMs: FROM, toMs: TO, interval: '1m', intervalMs: 60_000 })

describe('isLogsQLStats', () => {
  it.each([
    ['{k8s.namespace.name="web"} error | stats by (k8s.pod.name) count() errors', true],
    ['* | STATS count()', true],
    ['* |stats\ncount()', true],
    ['{a="b"} error', false],
    ['{a="b"} "| stats count()"', false],
    ["{a='b'} 'x | stats'", false],
    ['* # | stats count()\n', false],
    ['k8s.pod.name:in(* | stats by (k8s.pod.name) count())', false],
    ['* | stats_total', false],
    ['* | fields a | stats sum(x)', true],
  ])('%s -> %s', (expr, want) => {
    expect(isLogsQLStats(expr)).toBe(want)
  })

  it('takes dotted field names', () => {
    expect(['k8s.namespace.name', 'a_b', '_msg'].every((n) => LOGSQL_FIELD_NAME.test(n))).toBe(true)
    expect(['.a', '1a', 'a b', 'a"'].some((n) => LOGSQL_FIELD_NAME.test(n))).toBe(false)
  })
})

describe('interpolateLogsQL', () => {
  const w = (expr: string, ...v: ScopeVariable[]) => interpolateLogsQL(expr, scope(...v))

  it('writes a value as text of its "…" string, with the escapes of that string and no \\\' in it', () => {
    for (const value of ["it's", 'say "hi"', 'a\\b', 'tab\there', 'line\nbreak', 'plain']) {
      const text = w('{app="web"} msg:"$v"', variable('v', [value])).text
      const body = /msg:"(.*)"$/s.exec(text)?.[1] as string
      expect(goUnquote(body, '"'), JSON.stringify(value)).toBe(value)
      expect(body).not.toContain("\\'")
    }
  })

  it("writes a value as text of its '…' string, \\' escaped there and \\\" not", () => {
    for (const value of ["it's", 'say "hi"', 'a\\b']) {
      const text = w("msg:'$v'", variable('v', [value])).text
      const body = /^msg:'(.*)'$/s.exec(text)?.[1] as string
      expect(goUnquote(body, "'"), JSON.stringify(value)).toBe(value)
      expect(body).not.toContain('\\"')
    }
  })

  it('joins several values with | only in a regex string (=~ !~ :~ and a bare ~), each regex-escaped', () => {
    const v = variable('ns', ['web', 'a.b', 'x|y'])
    for (const [expr, head] of [['{k8s.namespace.name=~"$ns"}', 'k8s.namespace.name=~'], ['{a!~"$ns"}', 'a!~'], ['_msg:~"$ns"', '_msg:~'], ['~"$ns"', '~']] as const) {
      const text = w(expr, v).text
      const body = new RegExp(`${head.replace(/[.~!=]/g, '\\$&')}"(.*)"`, 's').exec(text)?.[1] as string
      const re = goUnquote(body, '"') as string
      expect(re).toBe('(web|a\\.b|x\\|y)')
      const matches = (s: string) => new RegExp(`^(?:${re})$`).test(s)
      expect([matches('web'), matches('a.b'), matches('aXb'), matches('x|y'), matches('x'), matches('webs')]).toEqual([true, true, false, true, false, false])
    }
  })

  it('does not send a variable of several values anywhere but a regex string', () => {
    const v = variable('ns', ['web', 'api'])
    expect(w('{a="$ns"}', v)).toMatchObject({ refused: 'ns' })
    expect(w('a:in($ns)', v)).toMatchObject({ refused: 'ns' })
    expect(w('{a=~"$ns"}', v).refused).toBeUndefined()
  })

  it('writes outside a string only a number, a duration or a name', () => {
    expect(w('_time:$d | limit $n', variable('d', ['5m']), variable('n', ['10'])).refused).toBeUndefined()
    expect(w('* | limit $n', variable('n', ['10; drop'])).refused).toBe('n')
    expect(w('* | $f', variable('f', ['stats count()'])).refused).toBe('f')
    expect(w('* | $f', variable('f', ['fields'])).text).toBe('* | fields')
  })

  it('writes the all value of a variable of every option as its options', () => {
    const v = variable('ns', ['$__all'], { multi: true, includeAll: true, options: ['web', 'api'] })
    expect(w('{a=~"$ns"}', v).text).toBe('{a=~"(web|api)"}')
  })

  it('leaves a query with no variable as it is', () => {
    expect(w('{k8s.namespace.name="web"} error | stats count()').text).toBe('{k8s.namespace.name="web"} error | stats count()')
  })
})

describe('panelRequests of a LogsQL query', () => {
  const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
    cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, dashboard: 'd1', scope: { variables: [], fromMs: FROM, toMs: TO }, logStore: 'victorialogs', ...over,
  })
  const q = (kind: string, expr: string, over: object = {}, store = 'victorialogs'): Panel => ({ kind, queries: [{ refId: 'A', store, expr, ...over }] })
  const STATS = '{k8s.namespace.name="web"} error | stats by (k8s.pod.name) count() errors'

  it('sends a filter as lines in a logs panel and a stats query as numbers in a panel of numbers', () => {
    expect(panelRequests(q('logs', '{k8s.namespace.name="web"} error'), ctx())[0]).toMatchObject({ kind: 'logs', expr: '{k8s.namespace.name="web"} error', limit: 1000 })
    expect(panelRequests(q('timeseries', STATS), ctx())[0]).toMatchObject({ kind: 'logMetric', expr: STATS, instant: false })
    expect(panelRequests(q('stat', STATS), ctx())[0]).toMatchObject({ kind: 'logMetric', instant: false })
  })

  it('reads at one time for instant and for queryType stats, and not for queryType instant (VictoriaLogs: lines)', () => {
    expect(panelRequests(q('stat', STATS, { instant: true }), ctx())[0]).toMatchObject({ kind: 'logMetric', instant: true })
    expect(panelRequests(q('stat', STATS, { ext: { queryType: 'stats' } }), ctx())[0]).toMatchObject({ instant: true })
    expect(panelRequests(q('stat', STATS, { ext: { queryType: 'instant' } }), ctx())[0]).toMatchObject({ instant: false })
    expect(panelRequests(q('stat', STATS, { ext: { queryType: 'statsRange' } }), ctx())[0]).toMatchObject({ instant: false })
  })

  it('does not send lines to a panel of numbers or numbers to a logs panel', () => {
    expect(panelRequests(q('timeseries', '{a="b"} error'), ctx())[0]).toMatchObject({ kind: 'skipped', reason: 'logsqlLines' })
    expect(panelRequests(q('logs', STATS), ctx())[0]).toMatchObject({ kind: 'skipped', reason: 'logsqlStats' })
    expect(panelRequests(q('text', 'x'), ctx())[0]).toMatchObject({ kind: 'skipped', reason: 'store' })
  })

  it('does not send a query of the other log store, and says which the install has', () => {
    expect(panelRequests(q('logs', '{a="b"}', {}, 'victorialogs'), ctx({ logStore: 'loki' }))[0]).toMatchObject({ kind: 'skipped', reason: 'logStore', store: 'victorialogs', installed: 'loki' })
    expect(panelRequests(q('logs', '{a="b"}', {}, 'victorialogs'), ctx({ logStore: undefined }))[0]).toMatchObject({ reason: 'logStore', installed: 'loki' })
    expect(panelRequests(q('logs', '{a="b"}', {}, 'loki'), ctx())[0]).toMatchObject({ kind: 'skipped', reason: 'logStore', store: 'loki', installed: 'victorialogs' })
  })

  it('does not send a textbox value outside a string', () => {
    const textbox: ScopeVariable = { name: 't', kind: 'textbox', value: ['a b'], text: ['a b'], options: [] }
    const r = panelRequests(q('logs', '* | limit $t'), ctx({ scope: { variables: [textbox], fromMs: FROM, toMs: TO } }))[0]
    expect(r).toMatchObject({ kind: 'skipped', reason: 'textboxValue', variable: 't' })
  })

  it('keeps a Loki install as it was: LogQL read as LogQL, instant by queryType instant', () => {
    const loki = (kind: string, expr: string, over: object = {}) => q(kind, expr, over, 'loki')
    expect(panelRequests(loki('logs', '{app="web"}'), ctx({ logStore: undefined }))[0]).toMatchObject({ kind: 'logs' })
    expect(panelRequests(loki('logs', '{app="web"}'), ctx({ logStore: 'loki' }))[0]).toMatchObject({ kind: 'logs' })
    expect(panelRequests(loki('stat', 'count_over_time({app="web"}[5m])', { ext: { queryType: 'instant' } }), ctx({ logStore: 'loki' }))[0]).toMatchObject({ kind: 'logMetric', instant: true })
    expect(panelRequests(loki('stat', 'count_over_time({app="web"}[5m])', { ext: { queryType: 'stats' } }), ctx({ logStore: 'loki' }))[0]).toMatchObject({ instant: false })
  })
})

describe('Explore for LogsQL', () => {
  const at = (marked: string, store: 'victorialogs' = 'victorialogs') => {
    // ‸ marks the caret: the query holds | itself
    const caret = marked.indexOf('‸')
    const text = marked.slice(0, caret) + marked.slice(caret + 1)
    return { text, caret, ctx: contextAt(store, text, caret) }
  }

  it('reads a dotted field name in a stream selector, its value and a by (…) list', () => {
    expect(at('{k8s.namespace.‸').ctx).toMatchObject({ kind: 'labelName', prefix: 'k8s.namespace.' })
    expect(at('{k8s.namespace.name="we‸').ctx).toMatchObject({ kind: 'labelValue', label: 'k8s.namespace.name', op: '=', prefix: 'we' })
    expect(at('* | stats by (k8s.po‸').ctx).toMatchObject({ kind: 'grouping', prefix: 'k8s.po' })
  })

  it('offers pipes after | and stats functions after | stats, and nothing in a plain word', () => {
    const pipe = at('{a="b"} | st‸')
    expect(pipe.ctx).toMatchObject({ kind: 'logStage', prefix: 'st' })
    expect(languageWords('victorialogs', pipe.ctx!).map((s) => s.label)).toContain('stats')
    const fn = at('{a="b"} | stats by (a) co‸')
    expect(fn.ctx).toMatchObject({ kind: 'logStage', prefix: 'co', stats: true })
    const labels = languageWords('victorialogs', fn.ctx!).map((s) => s.label)
    expect(labels).toContain('count')
    expect(labels).not.toContain('fields')
    expect(applySuggestion(fn.text, fn.ctx!, { kind: 'function', label: 'count', insert: 'count()', caret: 6 })).toMatchObject({ text: '{a="b"} | stats by (a) count()', caret: 29 })
    expect(at('err‸').ctx).toBeNull()
  })

  it('reads field names and values through the log label route, a dotted name too, and refuses an odd name', async () => {
    api.logLabels.mockReset()
    api.logLabels.mockImplementation(async (_c: string, o: { label?: string }) => ({ values: o.label ? ['web', 'api'] : ['k8s.namespace.name', 'k8s.pod.name'] }))
    const src = completionSource({ store: 'victorialogs', cluster: 'kind-a', fromMs: FROM, toMs: TO, read: (_k, read) => read() })
    const names = await src.suggest({ kind: 'labelName', prefix: 'k8s', from: 1, to: 4 })
    expect(names.items.map((i) => i.label)).toEqual(['k8s.namespace.name', 'k8s.pod.name'])
    const values = await src.suggest({ kind: 'labelValue', prefix: '', from: 1, to: 1, label: 'k8s.namespace.name', op: '=' })
    expect(values.items.map((i) => i.label)).toEqual(['web', 'api'])
    expect(api.logLabels).toHaveBeenLastCalledWith('kind-a', expect.objectContaining({ label: 'k8s.namespace.name' }))
    api.logLabels.mockClear()
    expect((await src.suggest({ kind: 'labelValue', prefix: '', from: 1, to: 1, label: 'a"b', op: '=' })).items).toEqual([])
    expect(api.logLabels).not.toHaveBeenCalled()
  })

  it('draws a LogsQL query in logs, a stats one in the kinds of numbers, and offers one log store, not both', () => {
    expect(kindsFor('victorialogs', '{a="b"} error')).toEqual(['logs'])
    expect(kindsFor('victorialogs', '{a="b"} | stats count()')).toEqual(['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'heatmap', 'histogram', 'barchart', 'piechart', 'datagrid', 'boxplot', 'hostmap'])
    expect(storesFor('victorialogs')).toEqual(['prometheus', 'victorialogs', 'tempo'])
    expect(storesFor('loki')).toEqual(['prometheus', 'loki', 'tempo'])
    expect(exploreKindOf('victorialogs')).toBe('logs')
  })

  it('opens a span link in the install\'s log store', () => {
    const logs = { on: true, query: '{"k8s.pod.name"="p"}', start: '2026-12-08T00:00:00Z', end: '2026-12-08T00:01:00Z' }
    const answer = (store?: string) => ({ mode: 'auto', kind: 'spanToLogs' as const, logs: { ...logs, ...(store ? { store } : {}) } })
    expect(resultOf('spanToLogs', answer())).toMatchObject({ state: 'go', href: expect.stringContaining('store=loki') })
    expect(resultOf('spanToLogs', answer('victorialogs'))).toMatchObject({ state: 'go', href: expect.stringContaining('store=victorialogs') })
  })
})

describe('the screens on each kind of install', () => {
  const page: PageContextValue = {
    pageType: 'other', pageTitle: '', path: '/explore',
    registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
    getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
  }
  const drawWith = (backend: string | undefined, el: () => ReturnType<typeof createElement>, address = '/explore?cluster=kind-a', other?: string) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write', 'resource.pod.read'] }, cluster_namespaces: {} })
    qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
    if (backend !== undefined) qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend } })
    // another cluster's answer in the cache, which the selected cluster's kind must never be read from
    if (other !== undefined) qc.setQueryData(['cluster-features', 'kind-b'], { logSearch: { enabled: true, clusters: [], backend: other } })
    return renderToStaticMarkup(
      createElement(MemoryRouter, { initialEntries: [address] },
        createElement(QueryClientProvider, { client: qc },
          createElement(I18nextProvider, { i18n },
            createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
              createElement(PageContextCtx.Provider, { value: page }, el()))))))
  }
  const explore = (backend: string | undefined, address: string) => drawWith(backend, () => createElement(ExplorePage), address)

  it('runs a LogsQL query in Explore on a VictoriaLogs install, as logs', () => {
    const html = explore('victorialogs', '/explore?cluster=kind-a&store=victorialogs&expr=%7Ba%3D%22b%22%7D%20error&from=now-1h&to=now')
    expect(html).toContain('data-testid="explore-ran"')
    expect(html).toMatch(/data-kind="logs"/)
    // the line of how the store draws a query is in the help popover, closed in a static render
    expect(html).not.toContain('A LogsQL query without a stats pipe is drawn as a logs panel')
    expect(html).toContain('data-testid="explore-keys-toggle"')
    expect(html).not.toContain('data-testid="explore-notice"')
  })

  it('does not run a LogsQL link on a Loki install, nor a LogQL link on a VictoriaLogs one, and says why', () => {
    const toLoki = explore('','/explore?cluster=kind-a&store=victorialogs&expr=%7Ba%3D%22b%22%7D&from=now-1h&to=now')
    expect(toLoki).not.toContain('data-testid="explore-ran"')
    expect(toLoki).toMatch(/This query is Logs \(LogsQL\), and this cluster(?:'|&#x27;)s log store is Logs \(LogQL\)\. It was not run\./)
    const toVl = explore('victorialogs', '/explore?cluster=kind-a&store=loki&expr=%7Ba%3D%22b%22%7D&from=now-1h&to=now')
    expect(toVl).not.toContain('data-testid="explore-ran"')
    expect(toVl).toContain('It was not run.')
  })

  it('reads the selected cluster\'s log store, never another cluster\'s cached answer', () => {
    const link = '/explore?cluster=kind-a&store=victorialogs&expr=%7Ba%3D%22b%22%7D&from=now-1h&to=now'
    // kind-a is Loki (no backend), kind-b is VictoriaLogs: the LogsQL link is not run on kind-a
    const html = drawWith('', () => createElement(ExplorePage), link, 'victorialogs')
    expect(html).not.toContain('data-testid="explore-ran"')
    expect(html).toContain('It was not run.')
    // and the other way round: kind-a VictoriaLogs, kind-b Loki
    const back = drawWith('victorialogs', () => createElement(ExplorePage), link, '')
    expect(back).toContain('data-testid="explore-ran"')
  })

  it('names the cluster\'s store kind from its own features only', () => {
    expect(backendOf(undefined)).toBe('loki')
    expect(backendOf({ logSearch: { enabled: true, clusters: [] } } as never)).toBe('loki')
    expect(backendOf({ logSearch: { enabled: true, clusters: [], backend: 'victorialogs', defaultBackend: 'victorialogs' } } as never)).toBe('victorialogs')
    expect(backendOf({ logSearch: { enabled: true, clusters: [], backend: 'loki', defaultBackend: 'victorialogs' } } as never)).toBe('loki')
  })

  it('keeps the Loki install\'s Explore as it was', () => {
    const html = explore('', '/explore?cluster=kind-a&store=loki&expr=%7Bapp%3D%22web%22%7D&kind=stat')
    expect(html).toContain('data-testid="explore-ran"')
    expect(html).not.toContain('A LogQL log query is drawn as a logs panel')
    expect(html).toContain('data-testid="explore-keys-toggle"')
    expect(html).not.toContain('data-testid="explore-notice"')
  })

  // the editor itself draws in a portal (no document here): its store list is this function's answer
  it('lists the install\'s log store in the panel editor in the place of the other', () => {
    expect(storeChoices('victorialogs', 'victorialogs')).toEqual(['prometheus', 'victorialogs', 'tempo'])
    expect(storeChoices('loki', 'loki')).toEqual(['prometheus', 'loki', 'tempo'])
    expect(storeChoices('loki')).toEqual(['prometheus', 'loki', 'tempo'])
    // a query already of the other store keeps its own entry
    expect(storeChoices('victorialogs', 'loki')).toEqual(['prometheus', 'victorialogs', 'tempo', 'loki'])
  })
})

describe('the module locales', () => {
  const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]))
  it('hold the new keys in en and ko alike', () => {
    for (const k of ['explore.storeVictoriaLogs', 'explore.otherLogStore', 'panel.skippedLogStore', 'panel.skippedLogsqlStats', 'panel.skippedLogsqlLines']) {
      for (const m of [enModule, koModule]) expect(keys(m).some((x) => x.endsWith(k))).toBe(true)
    }
    expect(keys(enModule).filter((x) => /VictoriaLogs|Logsql|LogStore|logsqlOnly/.test(x)).length).toBe(keys(koModule).filter((x) => /VictoriaLogs|Logsql|LogStore|logsqlOnly/.test(x)).length)
  })
})
