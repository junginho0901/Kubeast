import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The log view run in react-dom with a few DOM parts (panels/fakeDom.ts): what the panel draws from the lines it holds,
// and, counted at the one client every read of it goes through, what it reads and when.

await vi.hoisted(async () => (await import('../panels/fakeDom')).installFakeDom())

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))
// the AI button reads the person's grants through the query client and the cluster list, which this test counts the reads of: it is drawn in AskNoteButton.test.ts
vi.mock('../ai/AskNote', () => ({ default: () => null, AskNoteScope: ({ children }: { children: unknown }) => children }))
vi.mock('@/utils/signalLinks', async (orig) => ({ ...(await orig<typeof import('@/utils/signalLinks')>()), readLineLinks: async () => ({ mode: 'off' }) }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import type { LogSearchLine } from '@/services/api/types'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { byTestId, propsOf, walk, type FakeNode } from '../panels/fakeDom'
import LogsPanel from '../panels/LogsPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
let container: FakeNode
beforeEach(() => {
  get.mockReset()
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const T0 = Date.parse('2026-12-11T10:00:00Z')
const iso = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const mk = (sec: number, text: string, over: Partial<LogSearchLine> = {}): LogSearchLine => ({ ts: iso(sec), line: text, namespace: 'apps', pod: 'web-1', container: 'main', ...over })

async function show(logs: LogSearchLine[], panel: Panel = { kind: 'logs' }, extra: Record<string, unknown> = {}, grants?: unknown) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (grants) client.setQueryData(['me'], grants)
  const el = createElement(LogsPanel, { panel, title: 'x', result: { frames: [], moreSeries: 0, logs, logsTruncated: false } as never, fromMs: T0, toMs: T0 + 600_000, ...extra })
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))))
  })
}
const call = (node: FakeNode, handler: string, event: object = {}) => act(async () => { propsOf(node)[handler](event) })
const all = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const one = (id: string) => byTestId(container, id) as FakeNode
const texts = () => all('logs-panel-line').map((n) => n.textContent)

describe('the lines, density and facets', () => {
  const logs = [mk(1, 'level=error boom'), mk(2, 'GET /a 200'), mk(3, 'level=warn slow', { pod: 'web-2' }), mk(4, 'GET /b 200', { pod: 'web-2' })]

  it('draws the density, the volume and no read', async () => {
    await show(logs)
    expect(one('logs-density-error').textContent).toContain('1 error')
    expect(all('logs-volume-bar')).toHaveLength(48)
    expect(get).not.toHaveBeenCalled()
  })

  it('keeps the lines of a level when its chip is pressed, and all again when pressed twice', async () => {
    await show(logs)
    await call(one('logs-density-error'), 'onClick')
    expect(texts()).toHaveLength(1)
    expect(texts()[0]).toContain('boom')
    await call(one('logs-density-error'), 'onClick')
    expect(texts()).toHaveLength(4)
  })

  it('keeps facets behind a button, drops a value from them, and says when nothing is kept', async () => {
    await show(logs)
    expect(all('logs-facets')).toHaveLength(0)
    await call(one('logs-facets-toggle'), 'onClick')
    expect(all('logs-facets')).toHaveLength(1)
    const drops = all('logs-facet-drop')
    expect(drops.length).toBeGreaterThan(0)
    await call(all('logs-facet-keep').find((n) => n.textContent.includes('web-1')) as FakeNode, 'onClick')
    expect(texts()).toHaveLength(2)
    await call(all('logs-facet-keep').find((n) => n.textContent.includes('web-2')) as FakeNode, 'onClick')
    expect(texts()).toHaveLength(4)
    await call(all('logs-facet-drop').find((n) => n.attributes['aria-label']?.includes('web-1')) as FakeNode, 'onClick')
    expect(texts()).toHaveLength(2)
  })

  it('offers the facets toggle even where the lines have nothing to choose between, so a pinned value stays reachable', async () => {
    await show([mk(1, 'a'), mk(2, 'b')])
    expect(all('logs-facets-toggle')).toHaveLength(1)
  })

  it('narrows the range from a drag over the bars, through the view\'s zoom', async () => {
    const zoom = vi.fn()
    await show(logs, { kind: 'logs' }, { onZoom: zoom })
    const bars = one('logs-volume').childNodes[0] as FakeNode
    ;(bars as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect = () => ({ left: 0, width: 480 })
    await call(bars, 'onPointerDown', { clientX: 0 })
    await call(bars, 'onPointerMove', { clientX: 50 })
    await call(bars, 'onPointerUp')
    expect(zoom).toHaveBeenCalledWith(T0, T0 + 6 * 12_500)
  })
})

describe('the line drawer', () => {
  const json = '{"level":"error","http":{"status":503}}'
  const logs = [mk(1, 'first'), mk(2, json), mk(3, 'third')]

  it('opens on a press without a read, shows overview, fields and JSON, and moves with the arrow keys and closes with Esc', async () => {
    await show(logs, { kind: 'logs', options: { sortOrder: 'Ascending' } })
    await call(all('logs-panel-open')[1], 'onClick')
    expect(get).not.toHaveBeenCalled()
    expect(one('logs-drawer-overview').textContent).toContain('apps')
    await call(one('logs-drawer-tab-fields'), 'onClick')
    expect(all('logs-drawer-field').map((n) => n.textContent).join('|')).toContain('http.status')
    await call(one('logs-drawer-tab-json'), 'onClick')
    expect(one('logs-drawer-json').textContent).toContain('"status": 503')
    await call(one('logs-drawer'), 'onKeyDown', { key: 'ArrowDown', preventDefault() {} })
    expect(all('logs-panel-line').map((n) => n.attributes['data-open'])).toEqual(['false', 'false', 'true'])
    expect(all('logs-drawer-tab-json')).toHaveLength(0)
    await call(one('logs-drawer'), 'onKeyDown', { key: 'Escape', preventDefault() {} })
    expect(all('logs-drawer')).toHaveLength(0)
  })

  it('keeps or drops the lines of a field value from the drawer', async () => {
    await show(logs, { kind: 'logs', options: { sortOrder: 'Ascending' } })
    await call(all('logs-panel-open')[1], 'onClick')
    await call(one('logs-drawer-tab-fields'), 'onClick')
    const row = all('logs-drawer-field').find((n) => n.textContent.includes('http.status')) as FakeNode
    const drop = walk(row).find((n) => n.attributes['data-testid'] === 'logs-field-drop') as FakeNode
    await call(drop, 'onClick')
    expect(texts().join('|')).not.toContain('503')
    expect(all('logs-drawer')).toHaveLength(0)
  })

  it('reads the neighbours once per press of "context", and not again by itself', async () => {
    get.mockResolvedValue({ data: { lines: [mk(0, 'before'), mk(2, json), mk(5, 'after')], truncated: false } })
    await show(logs, { kind: 'logs', options: { sortOrder: 'Ascending' } }, { cluster: 'c-1' })
    await call(all('logs-panel-open')[1], 'onClick')
    await call(one('logs-drawer-context'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/cluster/namespaces/apps/logsearch')
    expect(get.mock.calls[0][1].params).toMatchObject({ pod: 'web-1', container: 'main', cluster: 'c-1', limit: 200 })
    expect(all('logs-context-line').map((n) => n.textContent)).toEqual([expect.stringContaining('before'), expect.stringContaining('503'), expect.stringContaining('after')])
    await call(all('logs-panel-open')[0], 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('the patterns screen', () => {
  it('is offered with the cluster and the panel own stream selector only, and reads once when opened, by that selector', async () => {
    await show([mk(1, 'a')])
    expect(all('logs-patterns-open')).toHaveLength(0)
    await act(async () => { root!.unmount() })
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1' })
    expect(all('logs-patterns-open')).toHaveLength(0)
    await act(async () => { root!.unmount() })
    get.mockResolvedValue({ data: { patterns: [{ pattern: 'GET <_> 200', count: 7, first: iso(0), last: iso(9) }], total: 1, truncated: false, effectiveQuery: '{}' } })
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1', logExpr: '{app="web"} |= "GET"' })
    expect(get).not.toHaveBeenCalled()
    await call(one('logs-patterns-open'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/cluster/namespaces/apps/logsearch/patterns')
    expect(get.mock.calls[0][1].params).toMatchObject({ q: '{app="web"}', cluster: 'c-1' })
    expect(one('logs-pattern').textContent).toContain('GET <_> 200')
    // View all in Explore: an address only, no read; the pattern's query, the panel's range, cluster and namespace
    const to = one('logs-pattern-explore').attributes['href']
    const q = new URL(to, 'http://x').searchParams
    expect(q.get('store')).toBe('loki')
    expect(q.get('kind')).toBe('logs')
    expect(q.get('expr')).toBe('{app="web"} |~ "GET .* 200"')
    expect(q.get('from')).toBe(String(T0))
    expect(q.get('to')).toBe(String(T0 + 600_000))
    expect(q.get('cluster')).toBe('c-1')
    expect(q.get('namespace')).toBe('apps')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('gives no View all in Explore link where the lines span namespaces or the query is past 4096 bytes', async () => {
    get.mockResolvedValue({ data: { patterns: [{ pattern: 'GET <_> 200', count: 7, first: iso(0), last: iso(9) }], total: 1, truncated: false, effectiveQuery: '{}' } })
    await show([mk(1, 'a'), mk(2, 'b', { namespace: 'other' })], { kind: 'logs' }, { cluster: 'c-1', logExpr: '{app="web"}' })
    await call(one('logs-patterns-open'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(all('logs-pattern')).toHaveLength(1)
    expect(all('logs-pattern-explore')).toHaveLength(0)
    await act(async () => { root!.unmount() })
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1', logExpr: `{app="${'x'.repeat(4200)}"}` })
    await call(one('logs-patterns-open'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(all('logs-pattern')).toHaveLength(1)
    expect(all('logs-pattern-explore')).toHaveLength(0)
  })

  it("on a VictoriaLogs panel is offered by the query's filter part and reads once, by that filter", async () => {
    get.mockResolvedValue({ data: { patterns: [{ pattern: 'GET <N> 200', count: 7, first: iso(0), last: iso(9) }], total: 1, truncated: false, effectiveQuery: '*' } })
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1', logStore: 'victorialogs', logExpr: 'k8s.pod.name:web error | limit 10' })
    expect(get).not.toHaveBeenCalled()
    await call(one('logs-patterns-open'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][1].params).toMatchObject({ q: 'k8s.pod.name:web error', cluster: 'c-1' })
    expect(one('logs-pattern').textContent).toContain('GET <N> 200')
    // Show lines: one read through the log query route, the filter grouped, the line filter anchored
    get.mockResolvedValue({ data: { lines: [], truncated: false, bytes: 0 } })
    await call(one('logs-pattern-lines-toggle'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(get).toHaveBeenCalledTimes(2)
    expect(get.mock.calls[1][0]).toBe('/cluster/namespaces/apps/logsearch/query')
    expect(get.mock.calls[1][1].params.q).toBe('(k8s.pod.name:web error) _msg:~"^GET .* 200$"')
  })

  it('says the pattern ingester is off, and draws no list, when the server says so', async () => {
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1', logExpr: '{app="web"}' })
    get.mockRejectedValueOnce({ response: { status: 404, data: { detail: 'log patterns not served by this log store (Loki needs pattern_ingester.enabled)' } } })
    await call(one('logs-patterns-open'), 'onClick')
    await act(async () => { await Promise.resolve() })
    expect(one('logs-patterns-off').textContent).toContain('pattern ingester is off')
    expect(all('logs-pattern')).toHaveLength(0)
    // a failed read is not asked again by itself
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('the volume of a cut list and the patterns for a limited grant', () => {
  const rows = [mk(300, 'a'), mk(400, 'b'), mk(500, 'c')]

  it('hatches the spans before the oldest line held when the store cut the list, and says how many lines it counted', async () => {
    await show(rows, { kind: 'logs' }, { result: { frames: [], moreSeries: 0, logs: rows, logsTruncated: true } })
    const bars = all('logs-volume-bar')
    expect(bars[0].attributes['data-unread']).toBe('true')
    expect(bars[47].attributes['data-unread']).toBe('false')
    expect(one('logs-volume-basis').textContent).toContain('newest 3 lines')
    await act(async () => { root!.unmount() })
    await show(rows)
    expect(all('logs-volume-bar').some((b) => b.attributes['data-unread'] === 'true')).toBe(false)
    expect(all('logs-volume-basis')).toHaveLength(0)
  })

  it('offers no patterns to a grant limited to namespaces when the lines span several, and offers them for one namespace', async () => {
    const limited = { permissions_matrix: {}, cluster_namespaces: { 'c-1': ['apps'] } }
    const two = [mk(1, 'a'), mk(2, 'b', { namespace: 'other' })]
    await show(two, { kind: 'logs' }, { cluster: 'c-1', logExpr: '{app="web"}' }, limited)
    expect(all('logs-patterns-open')).toHaveLength(0)
    await act(async () => { root!.unmount() })
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1', logExpr: '{app="web"}' }, limited)
    expect(all('logs-patterns-open')).toHaveLength(1)
    await act(async () => { root!.unmount() })
    await show(two, { kind: 'logs' }, { cluster: 'c-1', logExpr: '{app="web"}' })
    expect(all('logs-patterns-open')).toHaveLength(1)
  })
})

describe('long lists', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => mk(i, `line ${i}`))

  it('draws a short list whole', async () => {
    await show(many(100))
    expect(texts()).toHaveLength(100)
  })

  it('draws a window of a long list of one-height rows, with the rest as space', async () => {
    await show(many(1000), { kind: 'logs', options: { sortOrder: 'Ascending' } })
    const n = texts().length
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThan(100)
    expect(texts()[0]).toContain('line 0')
    const list = walk(container).find((x) => x.nodeName === 'OL') as FakeNode
    await call(list, 'onScroll', { currentTarget: { scrollTop: 10_000 } })
    expect(texts()[0]).toContain('line 492')
    expect(texts().length).toBeLessThan(100)
    expect(all('logs-pages')).toHaveLength(0)
  })

  it('cuts a long list of wrapped rows into pages of a hundred', async () => {
    await show(many(250), { kind: 'logs', options: { sortOrder: 'Ascending', wrapLogMessage: true } })
    expect(texts()).toHaveLength(100)
    expect(one('logs-pages').textContent).toContain('Page 1 of 3')
    await call(one('logs-page-next'), 'onClick')
    await call(one('logs-page-next'), 'onClick')
    expect(texts()).toHaveLength(50)
    expect(texts()[0]).toContain('line 200')
    expect(one('logs-pages').textContent).toContain('Page 3 of 3')
  })

  it('opens on the page and the place of the line an address names', async () => {
    await show(many(1000), { kind: 'logs', options: { sortOrder: 'Ascending' } }, { focusLine: iso(900) })
    expect(texts().some((t) => t.includes('line 900'))).toBe(true)
  })
})

describe('the live tail', () => {
  class FakeSource {
    static made: FakeSource[] = []
    static CLOSED = 2
    readyState = 1
    closed = false
    onopen: (() => void) | null = null
    onmessage: ((e: { data: string; lastEventId: string }) => void) | null = null
    listeners = new Map<string, ((e: unknown) => void)[]>()
    constructor(public url: string) { FakeSource.made.push(this) }
    addEventListener(name: string, fn: (e: unknown) => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]) }
    close() { this.closed = true }
  }
  beforeEach(() => {
    FakeSource.made = []
    ;(globalThis as Record<string, unknown>).EventSource = FakeSource
  })

  it('opens nothing until "Follow" is pressed, follows the one pod, shows its lines and closes on stop', async () => {
    await show([mk(1, 'a'), mk(2, 'b')], { kind: 'logs' }, { cluster: 'c-1' })
    expect(FakeSource.made).toHaveLength(0)
    await call(one('logs-tail-open'), 'onClick')
    expect(FakeSource.made).toHaveLength(1)
    expect(FakeSource.made[0].url).toBe('/api/v1/cluster/namespaces/apps/pods/web-1/logs/stream?container=main&tail_lines=50&cluster=c-1')
    await act(async () => { FakeSource.made[0].onmessage?.({ data: 'live one', lastEventId: '' }) })
    expect(one('logs-tail').textContent).toContain('live one')
    await call(one('logs-tail-stop'), 'onClick')
    expect(FakeSource.made[0].closed).toBe(true)
    expect(all('logs-tail')).toHaveLength(0)
    expect(FakeSource.made).toHaveLength(1)
  })

  it('says why a followed log was refused at the cap, and closes it', async () => {
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1' })
    await call(one('logs-tail-open'), 'onClick')
    await act(async () => { FakeSource.made[0].listeners.get('stream-limit')?.[0]({ data: 'account' }) })
    expect(FakeSource.made[0].closed).toBe(true)
    expect(one('logs-tail').textContent).toContain('Not followed')
  })

  const source = () => FakeSource.made[FakeSource.made.length - 1]
  const emit = (data: string, at: string) => source().onmessage?.({ data, lastEventId: `2026-12-26T00:00:${at}Z#0` })
  const fire = (name: string, data?: string) => source().listeners.get(name)?.[0]({ data })
  const times = (text: string) => (one('logs-tail').textContent ?? '').split(text).length - 1
  const follow = async () => {
    await show([mk(1, 'a')], { kind: 'logs' }, { cluster: 'c-1' })
    await call(one('logs-tail-open'), 'onClick')
  }

  it('closes a log that ended instead of letting the browser open it again, and goes on under its lines on a press', async () => {
    await follow()
    await act(async () => { emit('last words', '01'); fire('finish', '{"reason":"ended"}') })
    expect(source().closed).toBe(true)
    expect(FakeSource.made).toHaveLength(1)
    expect(one('logs-tail').textContent).toContain('The log ended')
    await call(one('logs-tail-again'), 'onClick')
    expect(FakeSource.made).toHaveLength(2)
    expect(source().url).toMatch(/^\/api\/v1\/cluster\/namespaces\/apps\/pods\/web-1\/logs\/stream\?container=main&tail_lines=500&since_seconds=3[01]&cluster=c-1$/)
    // the last line comes again: nothing lies between it and the next
    await act(async () => { emit('last words', '01'); emit('next run', '02') })
    expect(times('last words')).toBe(1)
    expect(times('next run')).toBe(1)
    expect(one('logs-tail').textContent).not.toContain('may be missing')
  })

  it('says that lines may be missing when the new stream sends none of those shown', async () => {
    await follow()
    await act(async () => { emit('last words', '01'); fire('finish', '{"reason":"ended"}') })
    await call(one('logs-tail-again'), 'onClick')
    expect(one('logs-tail').textContent).not.toContain('may be missing')
    await act(async () => { emit('far later', '40'); emit('and on', '41') })
    expect(times('may be missing')).toBe(1)
    const text = one('logs-tail').textContent ?? ''
    expect(text.indexOf('last words')).toBeLessThan(text.indexOf('may be missing'))
    expect(text.indexOf('may be missing')).toBeLessThan(text.indexOf('far later'))
  })

  it.each(['line_too_long', 'not_read'])('gives the server\'s reason, not that the run is over, on %s', async (reason) => {
    await follow()
    await act(async () => { fire('error', 'a line is longer than 1 MiB; the log stops there'); fire('finish', `{"reason":"${reason}"}`) })
    expect(one('logs-tail').textContent).toContain('1 MiB')
    expect(one('logs-tail').textContent).not.toContain('The log ended')
  })

  it('drops what an earlier connection failed on once the next one opens and sends lines', async () => {
    await follow()
    await act(async () => { source().onopen?.(); fire('error', 'the API server did not answer') })
    expect(one('logs-tail').textContent).toContain('did not answer')
    await act(async () => { source().onopen?.(); emit('back again', '05') })
    expect(one('logs-tail').textContent).not.toContain('did not answer')
  })

  it('offers following again when the stream is closed for good or refused at the cap', async () => {
    await follow()
    await act(async () => { fire('error') })
    expect(all('logs-tail-again')).toHaveLength(0)
    source().readyState = FakeSource.CLOSED
    await act(async () => { fire('error') })
    await call(one('logs-tail-again'), 'onClick')
    await act(async () => { fire('stream-limit', 'account') })
    expect(all('logs-tail-again')).toHaveLength(1)
  })

  it('offers following in the toolbar only where the lines are of one pod', async () => {
    await show([mk(1, 'a'), mk(2, 'b', { pod: 'web-2' })])
    expect(all('logs-tail-open')).toHaveLength(0)
  })
})

describe('colour codes, chosen lines and the ends of the list', () => {
  const ESC = '\x1b'
  const logs = [mk(1, `${ESC}[31mone${ESC}[0m`), mk(2, 'two'), mk(3, 'three'), mk(4, 'four')]
  const list = () => walk(container).find((n) => n.nodeName === 'OL') as FakeNode
  // a key pressed on the list itself, unless `target` says otherwise; the fake page has no contains() of its own
  const own = { contains: (n: unknown) => n === own || walk(list()).includes(n as FakeNode) }
  const key = (k: string, extra: object = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, target: own, currentTarget: own, ...extra })
  const click = (i: number, extra: object) => call(all('logs-panel-line')[i], 'onClick', { shiftKey: false, ctrlKey: false, metaKey: false, preventDefault() {}, target: { closest: () => null }, ...extra })
  const chosen = () => all('logs-panel-line').map((n) => n.attributes['data-chosen'])
  const marked = () => all('logs-panel-line').map((n) => n.attributes['data-marked'])

  it('draws a coloured line as text with the codes gone', async () => {
    await show(logs)
    const coloured = texts().find((x) => x.includes('one')) ?? ''
    expect(coloured).toContain('one')
    expect(coloured).not.toContain('[31m')
    expect(coloured).not.toContain(ESC)
  })

  it('chooses with Shift (a range) and Ctrl (one more), copies with Ctrl+C without codes, clears with Esc', async () => {
    const write = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText: write } })
    await show(logs)
    // newest first: the lines are four, three, two, one
    await click(3, { ctrlKey: true })
    await click(1, { shiftKey: true })
    expect(chosen()).toEqual(['false', 'true', 'true', 'true'])
    await call(list(), 'onKeyDown', key('c', { ctrlKey: true }))
    expect(write).toHaveBeenCalledTimes(1)
    const copied = String((write.mock.calls as unknown as string[][])[0][0])
    expect(copied.split('\n')).toHaveLength(3)
    expect(copied).toContain('apps/web-1/main one')
    expect(copied).not.toContain(ESC)
    await call(list(), 'onKeyDown', key('Escape'))
    expect(chosen()).toEqual(['false', 'false', 'false', 'false'])
    await call(list(), 'onKeyDown', key('a', { ctrlKey: true }))
    expect(chosen()).toEqual(['true', 'true', 'true', 'true'])
    vi.unstubAllGlobals()
  })

  it('copies nothing with Ctrl+C when no line is chosen', async () => {
    const write = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText: write } })
    await show(logs)
    await call(list(), 'onKeyDown', key('c', { ctrlKey: true }))
    expect(write).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('goes to the first and last line with Home, End and the two buttons', async () => {
    await show(logs)
    await call(list(), 'onKeyDown', key('End'))
    expect(marked()).toEqual(['false', 'false', 'false', 'true'])
    await call(list(), 'onKeyDown', key('Home'))
    expect(marked()).toEqual(['true', 'false', 'false', 'false'])
    await call(one('logs-last'), 'onClick')
    expect(marked()[3]).toBe('true')
    await call(one('logs-first'), 'onClick')
    expect(marked()[0]).toBe('true')
  })

  it('opens the marked line on Enter of the list only, and leaves a menu drawn on the page its keys', async () => {
    await show(logs)
    const open = () => all('logs-panel-line').map((n) => n.attributes['data-open'])
    await call(list(), 'onKeyDown', key('j'))
    // Enter on the third line's button is that button's: nothing is stopped and the marked line stays shut
    const stopped = vi.fn()
    await call(list(), 'onKeyDown', key('Enter', { target: all('logs-panel-open')[2], preventDefault: stopped }))
    expect(stopped).not.toHaveBeenCalled()
    expect(open()).not.toContain('true')
    // a menu item is outside the list in the page: its End moves nothing here
    await call(list(), 'onKeyDown', key('End', { target: document.createElement('button') }))
    expect(marked()).toEqual(['true', 'false', 'false', 'false'])
    await call(list(), 'onKeyDown', key('Enter'))
    expect(open()).toEqual(['true', 'false', 'false', 'false'])
  })
})

describe('find in the lines held', () => {
  const logs = [mk(1, 'alpha one'), mk(2, 'beta'), mk(3, 'ALPHA two'), mk(4, 'gamma')]
  const found = () => all('logs-panel-line').map((n) => n.attributes['data-found'])
  const marked = () => all('logs-panel-line').map((n) => n.attributes['data-marked'])
  const type = async (v: string) => {
    await call(one('logs-find'), 'onChange', { target: { value: v } })
    await act(async () => { await new Promise((r) => setTimeout(r, 350)) })
  }

  it('marks the lines that match after the text settles, counts them and steps through them without a read', async () => {
    await show(logs)
    get.mockClear()
    await type('alpha')
    expect(one('logs-find-count').textContent).toContain('2')
    const f = found()
    expect(f.filter((x) => x === 'true')).toHaveLength(2)
    await call(one('logs-find-next'), 'onClick')
    const first = marked().indexOf('true')
    await call(one('logs-find-next'), 'onClick')
    const second = marked().indexOf('true')
    expect(second).not.toBe(first)
    await call(one('logs-find-next'), 'onClick')
    expect(marked().indexOf('true')).toBe(first)
    expect(get).not.toHaveBeenCalled()
  })

  it('shows no find marks for an empty text', async () => {
    await show(logs)
    await type('')
    expect(found().every((x) => x === undefined)).toBe(true)
  })
})

describe('reading older lines', () => {
  const first = [mk(30, 'newest'), mk(20, 'middle')]
  const readOlder = vi.fn()
  beforeEach(() => {
    readOlder.mockReset()
  })
  const cutShow = async (logsTruncated: boolean, extra: Record<string, unknown> = {}) => {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const el = createElement(LogsPanel, { panel: { kind: 'logs', options: extra.options ?? {} } as Panel, title: 'x', result: { frames: [], moreSeries: 0, logs: first, logsTruncated } as never, fromMs: T0, toMs: T0 + 600_000, readOlder, ...extra })
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))))
    })
  }

  it('offers the read only where the read was cut and a way to read exists', async () => {
    await cutShow(false)
    expect(all('logs-older')).toHaveLength(0)
    await act(async () => root!.unmount())
    root = null
    await cutShow(true, { readOlder: undefined })
    expect(all('logs-older')).toHaveLength(0)
  })

  it('reads before the oldest line held, adds the lines and stops at the start of the range', async () => {
    readOlder.mockResolvedValue({ lines: [mk(10, 'older one'), mk(20, 'middle')], truncated: false })
    await cutShow(true)
    await call(one('logs-older'), 'onClick')
    expect(readOlder).toHaveBeenCalledTimes(1)
    expect(readOlder.mock.calls[0][0]).toBe(T0 + 20_000)
    expect(texts().join('|')).toContain('older one')
    expect(texts().filter((x) => x.includes('middle'))).toHaveLength(1)
    expect(all('logs-older')).toHaveLength(0)
    expect(one('logs-end')).toBeDefined()
  })

  const olderList = () => walk(container).find((n) => n.nodeName === 'OL') as FakeNode
  // a list with nothing to read on scrolling has no scroll handler at all
  const scroll = (scrollTop: number, clientHeight = 100, scrollHeight = 400) => act(async () => { propsOf(olderList()).onScroll?.({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) })

  it('reads on scrolling only where the panel turns infinite scrolling on, and always on the button', async () => {
    readOlder.mockResolvedValue({ lines: [mk(10, 'older one')], truncated: false })
    await cutShow(true)
    await scroll(300)
    expect(readOlder).not.toHaveBeenCalled()
    await call(one('logs-older'), 'onClick')
    expect(readOlder).toHaveBeenCalledTimes(1)
  })

  it('reads once at the end of the list when infinite scrolling is on, even for two scroll events before it is drawn again', async () => {
    let finish: (v: { lines: LogSearchLine[]; truncated: boolean }) => void = () => undefined
    readOlder.mockReturnValue(new Promise((r) => { finish = r }))
    await cutShow(true, { options: { enableInfiniteScrolling: true } })
    await scroll(10)
    expect(readOlder).not.toHaveBeenCalled()
    await act(async () => {
      propsOf(olderList()).onScroll({ currentTarget: { scrollTop: 300, clientHeight: 100, scrollHeight: 400 } })
      propsOf(olderList()).onScroll({ currentTarget: { scrollTop: 300, clientHeight: 100, scrollHeight: 400 } })
    })
    expect(readOlder).toHaveBeenCalledTimes(1)
    await act(async () => finish({ lines: [mk(10, 'older one')], truncated: false }))
    expect(texts().join('|')).toContain('older one')
  })

  it('reads from the top only when the list is oldest first and scrolled all the way back to its top', async () => {
    readOlder.mockResolvedValue({ lines: [mk(10, 'older one')], truncated: false })
    await cutShow(true, { options: { enableInfiniteScrolling: true, sortOrder: 'Ascending' } })
    await scroll(30)
    expect(readOlder).not.toHaveBeenCalled()
    await scroll(0)
    expect(readOlder).toHaveBeenCalledTimes(1)
  })

  it('reads from a paged list only at its last page', async () => {
    readOlder.mockResolvedValue({ lines: [mk(10, 'older one')], truncated: false })
    // wrapped lines past one page: the first page is shown
    const many = Array.from({ length: 250 }, (_, i) => mk(1000 - i, `line ${i}`))
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const el = createElement(LogsPanel, { panel: { kind: 'logs', options: { wrapLogMessage: true, enableInfiniteScrolling: true } } as Panel, title: 'x', result: { frames: [], moreSeries: 0, logs: many, logsTruncated: true } as never, fromMs: T0, toMs: T0 + 1_200_000, readOlder })
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))))
    })
    await scroll(300)
    expect(readOlder).not.toHaveBeenCalled()
    // 250 lines are three pages of 100
    for (let k = 0; k < 2; k++) await call(one('logs-page-next'), 'onClick')
    await scroll(300)
    expect(readOlder).toHaveBeenCalledTimes(1)
  })

  it('reads from an oldest-first paged list only at the top of its first page, where the older lines join', async () => {
    readOlder.mockResolvedValue({ lines: [mk(10, 'older one')], truncated: false })
    const many = Array.from({ length: 250 }, (_, i) => mk(1000 - i, `line ${i}`))
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const el = createElement(LogsPanel, { panel: { kind: 'logs', options: { wrapLogMessage: true, enableInfiniteScrolling: true, sortOrder: 'Ascending' } } as Panel, title: 'x', result: { frames: [], moreSeries: 0, logs: many, logsTruncated: true } as never, fromMs: T0, toMs: T0 + 1_200_000, readOlder })
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))))
    })
    // the last page's top holds the newest lines: no read there
    for (let k = 0; k < 2; k++) await call(one('logs-page-next'), 'onClick')
    await scroll(0)
    expect(readOlder).not.toHaveBeenCalled()
    for (let k = 0; k < 2; k++) await call(one('logs-page-prev'), 'onClick')
    await scroll(0)
    expect(readOlder).toHaveBeenCalledTimes(1)
  })

  it('keeps the button for more when the page was cut, says when a read fails, and goes on after the retry', async () => {
    readOlder.mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce({ lines: [mk(10, 'o1')], truncated: true })
    await cutShow(true)
    await call(one('logs-older'), 'onClick')
    expect(all('logs-older-failed')).toHaveLength(1)
    await call(one('logs-older'), 'onClick')
    expect(all('logs-older')).toHaveLength(1)
    expect(readOlder).toHaveBeenCalledTimes(2)
    expect(texts().join('|')).toContain('o1')
  })
})

describe('the panel options of how a line looks', () => {
  const lines = [mk(2, 'level=error code=500 msg="boom" {"a":{"b":"x"}}', { ts: '2026-12-11T10:00:02.123456789Z' }), mk(1, 'plain line', { ts: '2026-12-11T10:00:01.5Z', pod: 'web-2' })]
  const showWith = (options: Record<string, unknown>) => show(lines, { kind: 'logs', options } as Panel)
  const first = () => all('logs-panel-line')[0]

  it('shows the time to the nanosecond when asked', async () => {
    await showWith({ showTime: true, timestampResolution: 'ns' })
    expect(first().textContent).toContain('.123456789')
  })

  it('hides the level word when the level is not to be shown', async () => {
    await showWith({})
    const withLevel = first().textContent.length
    await act(async () => root!.unmount())
    root = null
    await showWith({ showLogLevel: false })
    expect(first().textContent.length).toBeLessThan(withLevel)
  })

  it('draws the text smaller for the small font size', async () => {
    await showWith({ fontSize: 'small' })
    expect(String(walk(container).find((n) => n.nodeName === 'OL')?.attributes.class ?? '')).toContain('text-t1')
  })

  it('shows only the labels the lines do not share, and the shared ones once when asked', async () => {
    await showWith({ showLabels: true, showCommonLabels: true })
    // both lines share the namespace and the container, so only the pod is left on a line
    expect(all('logs-panel-labels').map((n) => n.textContent)).toEqual(['web-1', 'web-2'])
    expect(one('logs-common-labels').textContent).toBe('namespace=apps container=main')
  })

  it('shows every label of every line when the panel does not name showCommonLabels', async () => {
    await showWith({ showLabels: true })
    expect(all('logs-panel-labels').map((n) => n.textContent)).toEqual(['apps/web-1/main', 'apps/web-2/main'])
    expect(all('logs-common-labels')).toHaveLength(0)
  })

  it('draws the chosen fields as columns', async () => {
    await show([mk(2, '{"a":{"b":"x"}}'), mk(1, 'plain', { pod: 'web-2' })], { kind: 'logs', options: { displayedFields: ['pod', 'a.b'] } } as Panel)
    expect(all('logs-panel-column').map((n) => n.textContent)).toEqual(['web-1', 'x', 'web-2', '-'])
  })

  it('colours the parts of a line only when highlighting is on, and keeps its text', async () => {
    await showWith({ syntaxHighlighting: true })
    const text = first().textContent
    expect(text).toContain('level=error code=500 msg="boom"')
    expect(walk(first()).some((n) => String(n.attributes.class ?? '').includes('text-fg-warning-contrast'))).toBe(true)
  })

  it('opens no details when they are off', async () => {
    await showWith({ enableLogDetails: false })
    expect(all('logs-panel-open')).toHaveLength(0)
  })

  it('draws the details inside the list under the row in the inline mode, and below it otherwise', async () => {
    await showWith({ detailsMode: 'inline' })
    await call(all('logs-panel-open')[0], 'onClick')
    expect(all('logs-inline-drawer')).toHaveLength(1)
    await act(async () => root!.unmount())
    root = null
    await showWith({})
    await call(all('logs-panel-open')[0], 'onClick')
    expect(all('logs-inline-drawer')).toHaveLength(0)
    expect(all('logs-drawer')).toHaveLength(1)
  })

  it('counts a field\'s values among the lines shown from the details', async () => {
    await showWith({})
    await call(all('logs-panel-open')[0], 'onClick')
    await call(one('logs-drawer-tab-fields'), 'onClick')
    const pod = all('logs-drawer-field').find((n) => n.textContent.includes('pod'))!
    await call(walk(pod).find((n) => n.attributes['data-testid'] === 'logs-field-stats') as FakeNode, 'onClick')
    expect(all('logs-field-stats-list')[0].textContent).toContain('web-1')
  })
})

describe('a panel with its controls hidden', () => {
  const rows = [mk(1, 'level=error boom'), mk(2, 'level=info fine', { pod: 'web-2' })]

  it('draws no control but still says the list was cut and reads older lines, and says when that read fails', async () => {
    const readOlder = vi.fn().mockRejectedValue(new Error('no'))
    await show(rows, { kind: 'logs', options: { showControls: false } } as Panel, { result: { frames: [], moreSeries: 0, logs: rows, logsTruncated: true }, readOlder })
    for (const id of ['logs-toolbar', 'logs-volume', 'logs-first', 'logs-last', 'logs-end']) expect(all(id), id).toHaveLength(0)
    expect(container.textContent).toContain(i18n.t('dashboards.panel.logsTruncated', { count: 2 }))
    await call(one('logs-older'), 'onClick')
    expect(all('logs-older-failed')).toHaveLength(1)
  })

  it('lets every line through whatever was picked or typed before, and offers no filter in the details', async () => {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const draw = (options: Record<string, unknown>) => act(async () => {
      const el = createElement(LogsPanel, { panel: { kind: 'logs', options } as Panel, title: 'x', result: { frames: [], moreSeries: 0, logs: rows, logsTruncated: false } as never, fromMs: T0, toMs: T0 + 600_000 })
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))))
    })
    await draw({})
    await call(one('logs-density-error'), 'onClick')
    await call(one('logs-find'), 'onChange', { target: { value: 'boom' } })
    await act(async () => { await new Promise((r) => setTimeout(r, 350)) })
    expect(texts()).toHaveLength(1)
    await draw({ showControls: false })
    expect(texts()).toHaveLength(2)
    expect(all('logs-panel-line').map((n) => n.attributes['data-found'])).toEqual([undefined, undefined])
    await call(all('logs-panel-open')[0], 'onClick')
    await call(one('logs-drawer-tab-fields'), 'onClick')
    expect(all('logs-drawer-field').length).toBeGreaterThan(0)
    expect(all('logs-field-keep')).toHaveLength(0)
    expect(all('logs-field-drop')).toHaveLength(0)
  })
})

describe('the labels of a line', () => {
  const streamLabels = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`l${i}`, `v${i}`]))

  it('writes six in the column and counts the others', async () => {
    const others = Object.fromEntries(Object.keys(streamLabels).map((k) => [k, 'w']))
    await show([mk(2, 'a', { streamLabels }), mk(1, 'b', { streamLabels: others })], { kind: 'logs', options: { showLabels: true, 'kubeast.draw': { labels: 'unique' } } } as Panel)
    expect(all('logs-panel-labels')[0].textContent).toMatch(/^l0=v0 .*l5=v5 \+2$/)
  })

  it('says labels were left out, and offers no copy of a cut value', async () => {
    await show([mk(1, 'a', { streamLabels: { long: `${'x'.repeat(5000)}…` }, labelsCut: true })])
    await call(all('logs-panel-open')[0], 'onClick')
    await call(one('logs-drawer-tab-fields'), 'onClick')
    expect(all('logs-drawer-labels-cut')).toHaveLength(1)
    const group = one('logs-drawer-streamLabels')
    expect(walk(group).filter((n) => n.nodeName === 'BUTTON')).toHaveLength(0)
  })

  it('leaves the numbers strategy as it was under the grafana dedup switch', async () => {
    const lines = [mk(2, 'took 12 ms'), mk(1, 'took 34 ms')]
    await show(lines, { kind: 'logs', options: { dedupStrategy: 'numbers' } } as Panel)
    const plain = texts()
    await act(async () => root!.unmount())
    root = null
    await show(lines, { kind: 'logs', options: { dedupStrategy: 'numbers', 'kubeast.draw': { dedup: 'grafana' } } } as Panel)
    expect(texts()).toEqual(plain)
  })
})
