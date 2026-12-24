import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import type { AlertRouting, IntervalState, RoutingExplain, TimeHold } from '@/services/api/alertInbox'
import RoutingTab, { ExplainView } from './RoutingTab'
import { rereadDue } from './useStoreNow'

// The time intervals of a route on the Routing tab: whether they hold it now beside the name, and the definition
// in the box its name opens, in the tree and in a test of labels, in both languages.

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const nights: IntervalState = {
  name: 'nights', now: 'in', next_change: '2026-12-23T06:00:00Z',
  definition: [{ times: [{ start_time: '00:00', end_time: '06:00' }], weekdays: ['monday:friday'], location: 'Asia/Seoul', local_time: 'Wed 2026-12-23 01:00 KST' }],
}
const old: IntervalState = { name: 'old', now: 'out', never_again: true, definition: [{ years: ['2020'], location: 'UTC' }] }
const held: TimeHold = { state: 'held', by: ['nights'] }

function tree(hold: TimeHold | undefined): AlertRouting {
  return {
    route: { receiver: 'team', routes: [{ receiver: 'pager', mute_time_intervals: ['nights'], active_time_intervals: ['old'], time_hold: hold }] },
    receivers: [], time_intervals: ['nights', 'old'], intervals: [nights, old], inhibit_rules: 0, nodes: 2, read_at: '2026-12-22T01:00:00Z', evaluated_at: '2026-12-23T01:00:00Z',
  }
}

function draw(data: AlertRouting, receivedAt?: number) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } })
  qc.setQueryData(['alert-inbox', 'routing', 'self'], data, receivedAt ? { updatedAt: receivedAt } : undefined)
  told.layers.length = 0
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(RoutingTab))))
  return { html, layer: told.layers.at(-1) as { data: Record<string, unknown> } }
}

describe('time intervals on the Routing tab', () => {
  // what holds a notification besides time (a silence, an inhibit rule) is not read here: nothing is said to be sent
  it('says beside the names whether time holds the route, never that anything is sent, and as of when', () => {
    expect(draw(tree(held)).html).toMatch(/data-testid="routing-hold">held by time now \(nights\)</)
    const open = draw(tree({ state: 'not_held' })).html
    expect(open).toMatch(/data-testid="routing-hold">not held by time</)
    expect(open).not.toContain('sending')
    expect(open).toMatch(/data-testid="routing-hold-asof">as of 2026-12-2\d \d\d:00:00</)
    expect(draw(tree({ state: 'unknown', by: ['old'] })).html).toMatch(/data-testid="routing-hold">not known whether time holds it \(old\)</)
    expect(draw(tree(undefined)).html).not.toContain('routing-hold')
  })

  it('stops saying a state once a change foreseen after it is past, without reading again', () => {
    // answered at 01:00 by the store's clock, seven hours ago by the screen's: nights ended at 06:00
    const { html } = draw(tree(held), Date.now() - 7 * 3600_000)
    expect(html).toMatch(/data-testid="routing-hold">may have changed at [^<]+: read it again</)
    expect(html).not.toContain('held by time now')
    expect(html).not.toContain('routing-hold-asof')
    // the box of the name says the same, not that it is inside now or will change at a time gone by
    expect(html).toContain('nights: may have changed since it was read')
    expect(html).toContain('was to change at ')
  })

  it('reads again once for each change that passes, only while shown, and not again for one already read', () => {
    const at = (s: string) => Date.parse(s)
    const due = (storeNow: string, visible: boolean, readFor: number, evaluated = '2026-12-23T01:00:00Z', list = [nights]) =>
      rereadDue(list, ['nights'], evaluated, at(storeNow), visible, readFor)
    const change = at('2026-12-23T06:00:00Z')
    expect(due('2026-12-23T05:59:30Z', true, 0)).toBeUndefined()
    expect(due('2026-12-23T06:00:30Z', false, 0)).toBeUndefined()
    expect(due('2026-12-23T06:00:30Z', true, 0)).toBe(change)
    // read for: a failed read, or an answer that gives the same past change again, asks nothing more
    expect(due('2026-12-23T09:00:00Z', true, change)).toBeUndefined()
    expect(due('2026-12-23T09:00:00Z', true, change, '2026-12-23T06:00:31Z')).toBeUndefined()
    // an answer that gives a change before the time it was worked out, or another one already past it, does not loop
    expect(due('2026-12-23T09:00:00Z', true, 0, '2026-12-23T07:00:00Z')).toBeUndefined()
    expect(due('2026-12-23T09:00:00Z', true, change, undefined, [{ ...nights, next_change: '2026-12-23T05:00:00Z' }])).toBeUndefined()
    // several passed while away: one read for all of them, also when it fails
    const many = ['02', '03', '04'].map((h) => ({ ...nights, name: `n${h}`, next_change: `2026-12-23T${h}:00:00Z` }))
    const names = many.map((s) => s.name)
    let readFor = 0
    let reads = 0
    for (let i = 0; i < many.length + 1; i++) {
      const next = rereadDue(many, names, '2026-12-23T01:00:00Z', at('2026-12-23T09:00:00Z'), true, readFor)
      if (next !== undefined) { readFor = next; reads++ }
    }
    expect(reads).toBe(1)
    // an interval no held route names is not waited for
    expect(rereadDue([nights], ['old'], '2026-12-23T01:00:00Z', at('2026-12-23T09:00:00Z'), true, 0)).toBeUndefined()
  })

  it('says that the store\'s decision does not tell of time intervals, once, in the viewer\'s language', async () => {
    const explain: RoutingExplain = {
      labels: {}, read_at: '2026-12-22T01:00:00Z', intervals: [nights], matches: [],
      store_time_note: 'server words about time', notes: ['another note'],
    }
    await i18n.changeLanguage('ko')
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain })))
    await i18n.changeLanguage('en')
    expect(html).toContain('저장소의 알림 상태는 시간 구간을 말하지 않습니다')
    expect(html).not.toContain('server words about time')
    expect(html).toContain('another note')
  })

  it('gives each name a button that describes itself with the definition in the configuration\'s words', () => {
    const { html } = draw(tree(held))
    const names = [...html.matchAll(/<button type="button"[^>]*aria-describedby="([^"]+)"[^>]*data-testid="routing-interval-name"[^>]*>([^<]+)</g)]
    expect(names.map((m) => m[2])).toEqual(['nights', 'old'])
    for (const [, id] of names) expect(html).toContain(`id="${id}" role="tooltip" hidden=""`)
    for (const words of ['nights: inside it now', 'times: 00:00-06:00', 'weekdays: monday:friday', 'location: Asia/Seoul', 'clock there: Wed 2026-12-23 01:00 KST', 'changes at ', 'old: outside it now', 'years: 2020', 'it cannot be inside again']) {
      expect(html, words).toContain(words)
    }
  })

  it('draws the same for a route a test of labels took, with the store named as the source and its note', () => {
    const explain: RoutingExplain = {
      labels: {}, read_at: '2026-12-22T01:00:00Z', intervals: [nights],
      matches: [{ path: ['{}'], receiver: 'pager', group_wait: '30s', group_interval: '5m', repeat_interval: '4h', mute_time_intervals: ['nights'], time_hold: { ...held, source: 'store', note: 'a name the route uses is not defined', note_code: 'undefined', store_note: 'server words', store_note_code: 'store_mark', marked_by: ['nights'] } }],
    }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ExplainView, { explain })))
    expect(html).toContain('held by time now (nights) · as the store marked it')
    expect(html).toContain('Alertmanager marked this group muted by nights.')
    expect(html).toContain('A name the route uses is not defined.')
    expect(html).not.toContain('server words')
    expect(html).toContain('location: Asia/Seoul')
  })

  it('says it in Korean, the mute and active names staying English', async () => {
    await i18n.changeLanguage('ko')
    const { html } = draw(tree(held))
    await i18n.changeLanguage('en')
    expect(html).toContain('지금 시간으로 막는 중 (nights)')
    expect(html).toContain('mute: ')
    expect(html).toContain('nights: 지금 이 시간 안')
  })

  it('tells the floating chat which intervals are inside now', () => {
    const { layer } = draw(tree(held))
    expect(layer.data.time_intervals).toEqual([{ name: 'nights', now: 'in' }, { name: 'old', now: 'out' }])
  })
})
