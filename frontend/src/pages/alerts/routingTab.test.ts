import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { AlertRouting, RoutingExplain } from '@/services/api/alertInbox'
import RoutingTab, { ExplainView } from './RoutingTab'

// The Routing tab: the tree, the receivers and the inhibit rules as the store gave them, a failed read said with its
// reason on screen and to the floating chat, and no receiver setting anywhere in the markup.

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const ROUTING = ['alert-inbox', 'routing', 'self']
const answer: AlertRouting = {
  route: { receiver: 'team', group_by: ['alertname'], routes: [{ receiver: 'pager', matchers: ['severity="critical"'], continue: true, group_by: ['alertname'], group_by_unknown: true, mute_time_intervals: ['nights'] }] },
  receivers: [{ name: 'team', kinds: ['slack'], routes: 1 }, { name: 'pager', kinds: ['pagerduty', 'webhook'], routes: 1 }],
  time_intervals: ['nights'],
  inhibit_rules: 1,
  inhibit: [{ name: 'crit-over-warn', source: ['severity="critical"'], target: ['severity="warning"'], equal: ['namespace'] }],
  nodes: 2, config_hash: 'abcdef0123456789', read_at: '2026-12-22T01:00:00Z',
}

function draw(data: AlertRouting | undefined, err?: Error, extra?: (qc: QueryClient) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } })
  if (data !== undefined) qc.setQueryData(ROUTING, data)
  if (err) {
    const q = qc.getQueryCache().build(qc, { queryKey: ROUTING })
    q.setState({ ...q.state, status: 'error', error: err, errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
  }
  extra?.(qc)
  told.layers.length = 0
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(RoutingTab))))
  return { html, layer: told.layers.at(-1) as { summary: string; data: Record<string, unknown> } | null }
}
const failure = (status: number, detail: string) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })

describe('the Routing tab', () => {
  it('draws the route tree with its receivers, matchers, continue and the mute interval', () => {
    const { html } = draw(answer)
    expect((html.match(/data-testid="routing-route"/g) ?? []).length).toBe(2)
    expect(html).toContain('severity=&quot;critical&quot;')
    expect(html).toContain('nights')
    expect(html).toContain('every alert')
    expect(html).toContain('30s')
  })

  it('lists the receivers with their kinds and the inhibit rules with source, target and equal', () => {
    const { html } = draw(answer)
    expect(html).toContain('pagerduty, webhook')
    expect(html).toContain('crit-over-warn')
    expect(html).toContain('severity=&quot;warning&quot;')
    expect(html).toContain('namespace')
  })

  it('tells the floating chat the same: counts and receiver names, nothing of a receiver\'s settings', () => {
    const { layer } = draw(answer)
    expect(layer?.summary).toContain('2 routes, 2 receivers, 1 inhibit rules')
    expect(JSON.stringify(layer?.data)).toContain('pagerduty')
  })

  it('with no answer says why the store gave no configuration, on screen and to the chat', () => {
    const { html, layer } = draw(undefined, failure(502, 'alert store unreachable'))
    expect(html).toContain('data-testid="routing-failed"')
    expect(html).toContain('The alert store did not give its configuration: alert store unreachable')
    expect(layer?.summary).toContain('the alert store did not give its configuration (alert store unreachable)')
    expect(html).not.toContain('data-testid="routing-tree"')
  })

  it('says a refusal as the server worded it', () => {
    const { html, layer } = draw(undefined, failure(403, 'missing permission resource.pod.read across the cluster'))
    expect(html).toContain('missing permission resource.pod.read across the cluster')
    expect(JSON.stringify(layer?.data)).toContain('refused')
    // Kubeast's own refusal is not said as the store failing, on screen or to the chat
    expect(html).toContain('data-testid="routing-refused"')
    expect(html).toContain('Kubeast does not show this configuration to you')
    expect(html).not.toContain('did not give its configuration')
    expect(layer?.summary).toContain('Kubeast refused the read (missing permission')
    expect(layer?.summary).not.toContain('did not give its configuration')
  })

  it('says a store that fails as the store failing', () => {
    const { html, layer } = draw(undefined, failure(502, 'boom'))
    expect(html).toContain('data-testid="routing-failed"')
    expect(html).not.toContain('routing-refused')
    expect(layer?.summary).toContain('the alert store did not give its configuration (boom)')
  })

  it('marks each table bounded with its own reason, and not the tab as a whole', () => {
    const { html } = draw(answer)
    expect(html).not.toMatch(/data-testid="routing-tab"[^>]*data-list-bounded/)
    for (const id of ['routing-tree', 'routing-receivers', 'routing-inhibit']) expect(html, id).toMatch(new RegExp(`data-testid="${id}" data-list-bounded="[^"]+"`))
  })

  it('lists the first 200 receivers and says how many there are', () => {
    const many = { ...answer, receivers: Array.from({ length: 250 }, (_, i) => ({ name: `r${i}`, kinds: ['webhook'], routes: 0 })) }
    const { html } = draw(many)
    expect((html.match(/data-testid="routing-receiver"/g) ?? []).length).toBe(200)
    expect(html).toContain('200 of 250 receivers are listed.')
    expect(draw(answer).html).not.toContain('routing-receivers-cut')
  })

  it('says "not grouped" for group_by "..." in the tree and in a test alike', () => {
    const { html } = draw({ ...answer, route: { ...answer.route, group_by: ['...'], routes: [] } })
    expect(html).toContain('not grouped')
    const ex = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain: { labels: {}, matches: [{ path: ['{}'], receiver: 'r', group_by: ['...'], group_wait: '30s', group_interval: '5m', repeat_interval: '4h' }], read_at: '2026-12-22T01:00:00Z' } })))
    expect(ex).toContain('not grouped')
    expect(html).not.toContain('>...<')
  })

  it('says "all in one group" for an empty group_by, and the uncertain one beside it, in the tree and in a test alike', () => {
    // what the server sends: the grouping a route works with, so an uncertain child of a root with none has none too
    const { html } = draw({ ...answer, route: { ...answer.route, group_by: [], routes: [{ receiver: 'c', group_by: [] }] } })
    expect(html).toContain('all in one group')
    expect(html).not.toContain('data-testid="routing-group-unknown"')
    expect(draw(answer).html).toContain('data-testid="routing-group-unknown"')
    const ex = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain: { labels: {}, matches: [{ path: ['{}'], receiver: 'r', group_by: [], group_wait: '30s', group_interval: '5m', repeat_interval: '4h' }], read_at: '2026-12-22T01:00:00Z' } })))
    expect(ex).toContain('all in one group')
    expect(ex).not.toContain('routing-group-unknown')
  })

  it('keeps the tree on screen when a refresh fails, and says so', () => {
    const { html, layer } = draw(answer, failure(500, 'boom'))
    expect(html).toContain('data-testid="routing-refresh-failed"')
    expect(html).toContain('data-testid="routing-tree"')
    expect(layer?.summary).toContain('refresh failed: boom')
  })

  it('shows what a test of labels answered: routes taken, the store\'s decision, inhibit rules, silences and notes', () => {
    const explain: RoutingExplain = {
      labels: { alertname: 'Foo', namespace: 'pay' },
      matches: [{ path: ['{}', 'severity="critical"'], receiver: 'pager', group_wait: '30s', group_interval: '5m', repeat_interval: '4h', timing_defaults: ['group_wait'] }],
      store: [{ fingerprint: 'fp1', state: 'suppressed', receivers: ['pager'], silenced_by: ['s1'] }],
      inhibit: [{ name: 'crit-over-warn', source: [], target: [], predicted: false, source_count: 0, note: 'no source alert' }],
      silences: [{ id: 's1', state: 'active', matchers: ['namespace="pay"'], startsAt: '2026-12-22T00:00:00Z', endsAt: '2026-12-23T00:00:00Z', scope: 'cluster' }],
      notes: ['a note from the server'], read_at: '2026-12-22T01:00:00Z',
    }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain })))
    expect(html).toContain('{} › severity=&quot;critical&quot;')
    expect(html).toContain('30s (default)')
    expect(html).toContain('suppressed')
    expect(html).toContain('silenced by s1')
    expect(html).toContain('crit-over-warn')
    expect(html).toContain('no source alert now')
    expect(html).toContain('namespace=&quot;pay&quot;')
    expect(html).toContain('a note from the server')
  })

  it('draws nothing of the test before the form is sent, and a form that asks for it', () => {
    const { html } = draw(answer)
    expect(html).not.toContain('data-testid="routing-explain"')
    expect(html).toContain('data-testid="routing-test-run"')
    expect(html).toContain('btn btn-primary')
  })

  it('draws an empty answer as the sentences, not as empty tables', () => {
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain: { labels: { alertname: 'Foo' }, matches: [], read_at: '2026-12-22T01:00:00Z' } })))
    expect(html).toContain('No route takes an alert with these labels.')
    expect(html).toContain('The store holds no alert with these labels now.')
    expect(html).toContain('No silence covers these labels.')
    expect(html).toContain('No inhibit rule has target conditions these labels meet.')
  })
  it('says how many alerts and silences there are when a test lists only some of them', () => {
    const base: RoutingExplain = { labels: {}, matches: [], read_at: '2026-12-22T01:00:00Z', store: [{ fingerprint: 'f1', state: 'firing' }], silences: [{ id: 's1', state: 'active', matchers: [], endsAt: '2026-12-22T02:00:00Z' } as unknown as NonNullable<RoutingExplain['silences']>[number]] }
    const view = (explain: RoutingExplain) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain })))
    const cut = view({ ...base, store_total: 12, store_states: { firing: 7, silenced: 5 }, silences_total: 25, silences_blocking: 22 })
    expect(cut).toContain('12 alerts: 7 firing, 5 silenced. 1 shown.')
    expect(cut).toContain('25 silences: 22 muting these labels now. 1 shown.')
    const whole = view({ ...base, store_total: 1, store_states: { firing: 1 }, silences_total: 1, silences_blocking: 1 })
    expect(whole).not.toContain('-count"')
  })
})
