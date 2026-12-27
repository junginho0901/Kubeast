import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import type { AlertInboxItem } from '@/services/api/alertInbox'
import { ALERT_LANE_KEY, LANE_ROWS_MAX, alertLaneOn, laneCovers, laneOf, laneReads } from './alertLane'
import AlertLaneStrip from './AlertLaneStrip'
import { addDashboardsStrings } from './strings'

let granted = true
let limited: string[] | null = null
vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ has: () => granted, namespacesOn: () => limited }),
}))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const FROM = Date.parse('2026-12-11T00:00:00Z')
const TO = Date.parse('2026-12-11T06:00:00Z')
const alert = (id: string, status: AlertInboxItem['status'], startsAt: string, resolvedAt: string | null = null): AlertInboxItem => ({
  id, cluster: 'c1', fingerprint: id, alertname: `Alert${id}`, severity: 'critical', namespace: 'apps', labels: {}, summary: '',
  status, starts_at: startsAt, resolved_at: resolvedAt, first_received_at: startsAt, last_received_at: startsAt, received_count: 1,
  acknowledged: false, acked_by: '', acked_at: null, assignee: '', done: false, done_by: '', done_at: null, investigation: null,
})

describe('what a dashboard asks for', () => {
  it('asks for the lane only with enabled true, and asks nothing otherwise', () => {
    expect(alertLaneOn({ ext: { [ALERT_LANE_KEY]: { enabled: true } } })).toBe(true)
    expect(alertLaneOn({ ext: { [ALERT_LANE_KEY]: { enabled: 'yes' } } })).toBe(false)
    expect(alertLaneOn({ ext: { [ALERT_LANE_KEY]: true } })).toBe(false)
    expect(alertLaneOn({ ext: { 'kubeast.annotations': { rollouts: true } } })).toBe(false)
    expect(alertLaneOn({})).toBe(false)
  })
})

describe('the alerts the lane lists', () => {
  it('keeps the alerts open at some time in the range, firing first, then stale, then resolved', () => {
    const lane = laneOf([
      alert('r1', 'resolved', '2026-12-11T01:00:00Z', '2026-12-11T02:00:00Z'),
      alert('f1', 'firing', '2026-12-11T03:00:00Z'),
      alert('s1', 'stale', '2026-12-10T20:00:00Z'),
      alert('old', 'resolved', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z'),
      alert('later', 'firing', '2026-12-11T07:00:00Z'),
    ], FROM, TO)
    expect(lane.rows.map((a) => a.id)).toEqual(['f1', 's1', 'r1'])
    expect(lane.counts).toEqual({ firing: 1, stale: 1, resolved: 1 })
  })

  it('leaves out a state the inbox does not give, and cuts the rows at the limit', () => {
    const many = Array.from({ length: LANE_ROWS_MAX + 3 }, (_, i) => alert(`f${i}`, 'firing', `2026-12-11T0${i % 6}:00:00Z`))
    const odd = { ...alert('x', 'firing', '2026-12-11T01:00:00Z'), status: 'silenced' } as unknown as AlertInboxItem
    const lane = laneOf([...many, odd], FROM, TO)
    expect(lane.rows).toHaveLength(LANE_ROWS_MAX)
    expect(lane.more).toBe(3)
    expect(lane.rows.some((a) => a.id === 'x')).toBe(false)
  })
})

function html(on: boolean, seed: { features?: unknown; items?: AlertInboxItem[]; total?: number; counts?: Record<string, number>; error?: unknown }, open = true): string {
  // retryOnMount: a failed read with no answer is drawn as failed, not as being read again
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  if (seed.features) qc.setQueryData(['cluster-features', 'c1'], seed.features)
  if (seed.items) qc.setQueryData(['dashboards', 'alert-lane', 'c1'], { items: seed.items, total: seed.total ?? seed.items.length, counts: { firing: 0, stale: 0, resolved: 0, ...seed.counts }, stale_hours: 8, severities: [] })
  if (seed.error) qc.getQueryCache().build(qc, { queryKey: ['dashboards', 'alert-lane', 'c1'] }).setState({ status: 'error', error: seed.error as Error, errorUpdateCount: 1, fetchStatus: 'idle' })
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(AlertLaneStrip, { on, cluster: 'c1', fromMs: FROM, toMs: TO, defaultOpen: open })))))
}
const FEATURES_ON = { ai: { enabled: true }, alertInvestigation: { enabled: true } }
const ITEMS = [alert('f1', 'firing', '2026-12-11T03:00:00Z'), alert('r1', 'resolved', '2026-12-11T01:00:00Z', '2026-12-11T02:00:00Z')]

describe('the lane on the dashboard', () => {
  it('draws the alerts with a link into the inbox, "Investigate now" on an open one', () => {
    granted = true; limited = null
    const out = html(true, { features: FEATURES_ON, items: ITEMS })
    expect(out).toContain('data-testid="dashboard-alert-lane"')
    expect(out).toContain('1 firing · 0 stale · 1 resolved')
    expect(out).toContain('href="/alerts?alert=f1&amp;cluster=c1"')
    expect(out).toContain('Investigate now')
    expect(out).toContain('>Open<')
  })

  it('is one button with the firing count, and its list stays folded until it is opened', () => {
    granted = true; limited = null
    const folded = html(true, { features: FEATURES_ON, items: ITEMS }, false)
    expect(folded).toContain('data-testid="dashboard-alert-lane-toggle"')
    expect(folded).toContain('aria-expanded="false"')
    expect(folded).toMatch(/text-fg-critical" data-testid="dashboard-alert-lane-number">1</)
    expect(folded).toContain('1 firing · 0 stale · 1 resolved')
    expect(folded).not.toContain('dashboard-alert-lane-list')
    expect(html(true, { features: FEATURES_ON, items: ITEMS })).toContain('dashboard-alert-lane-list')
  })

  it('draws nothing when it is not asked for, whatever is read', () => {
    granted = true; limited = null
    expect(html(false, { features: FEATURES_ON, items: ITEMS })).toBe('')
  })

  it('draws nothing without the inbox (alert investigation off, or AI off), without the grant or on a namespace-limited one', () => {
    granted = true; limited = null
    expect(html(true, { features: { ai: { enabled: true }, alertInvestigation: { enabled: false } }, items: ITEMS })).toBe('')
    expect(html(true, { features: { ai: { enabled: false } }, items: ITEMS })).toBe('')
    expect(html(true, { items: ITEMS })).toBe('')
    granted = false
    expect(html(true, { features: FEATURES_ON, items: ITEMS })).toBe('')
    granted = true; limited = ['apps']
    expect(html(true, { features: FEATURES_ON, items: ITEMS })).toBe('')
  })
})

describe('a read that did not answer', () => {
  const failure = (status: number, detail: string) => ({ isAxiosError: true, message: detail, response: { status, data: { detail } } })
  it('says a refusal apart from a failure, and a refusal after the lane was drawn takes the lane down', () => {
    granted = true; limited = null
    const refused = html(true, { features: FEATURES_ON, items: ITEMS, error: failure(403, 'no grant') })
    expect(refused).toContain('data-testid="dashboard-alert-lane-refused"')
    expect(refused).not.toContain('data-testid="dashboard-alert-lane"')
    expect(html(true, { features: FEATURES_ON, error: failure(502, 'store down') })).toContain('data-testid="dashboard-alert-lane-failed"')
    const kept = html(true, { features: FEATURES_ON, items: ITEMS, error: failure(502, 'store down') })
    expect(kept).toContain('data-testid="dashboard-alert-lane-refresh-failed"')
    expect(kept).toContain('data-testid="dashboard-alert-lane"')
  })
})

describe('a read that stops short of the range', () => {
  const recent = (id: string, last: string) => ({ ...alert(id, 'resolved', last, last), last_received_at: last })
  it('covers the range when everything was read, or when the oldest read alert is older than the range', () => {
    expect(laneCovers([recent('a', '2026-12-11T03:00:00Z')], 1, {}, FROM)).toBe(true)
    expect(laneCovers([recent('a', '2026-12-10T03:00:00Z')], 500, {}, FROM)).toBe(true)
  })
  it('does not cover it when more are held than read and the oldest read one is inside or after the range start', () => {
    expect(laneCovers([recent('a', '2026-12-11T03:00:00Z')], 500, {}, FROM)).toBe(false)
    expect(laneCovers([alert('f', 'firing', '2026-12-10T01:00:00Z')], 500, {}, FROM)).toBe(false)
    expect(laneCovers([recent('a', '2026-12-10T03:00:00Z')], 500, { stale: 2 }, FROM)).toBe(false)
  })
  it('says the earlier part was not read instead of "none" when the read does not cover the range', () => {
    granted = true; limited = null
    const seed = { features: FEATURES_ON, items: [recent('a', '2026-12-11T20:00:00Z')], total: 500 }
    const out = html(true, seed)
    expect(out).toContain('Only the latest 1 alert was read')
    expect(out).not.toContain('No alerts in this time range')
    expect(html(true, { ...seed, total: 1 })).toContain('No alerts in this time range')
  })
  it('keeps the counts and adds the note when some alerts are listed but the read stops short', () => {
    granted = true; limited = null
    const out = html(true, { features: FEATURES_ON, items: ITEMS, total: 500 })
    expect(out).toContain('1 firing · 0 stale · 1 resolved')
    expect(out).toContain('data-testid="dashboard-alert-lane-partial"')
  })
})

describe('a lane read in part', () => {
  it('says so on the screen, not to a screen reader alone, and counts no zero', () => {
    granted = true; limited = null
    const recent = { ...alert('a', 'resolved', '2026-12-11T20:00:00Z', '2026-12-11T20:00:00Z'), last_received_at: '2026-12-11T20:00:00Z' }
    const out = html(true, { features: FEATURES_ON, items: ITEMS, total: 500 })
    expect(out).toMatch(/<span class="(?!sr-only)[^"]*" data-testid="dashboard-alert-lane-partial"/)
    expect(out).toMatch(/dashboard-alert-lane-number">1\+</)
    const none = html(true, { features: FEATURES_ON, items: [{ ...recent, starts_at: '2027-01-01T00:00:00Z', resolved_at: '2027-01-01T00:00:00Z' }], total: 500 })
    expect(none).toMatch(/dashboard-alert-lane-number">\?</)
  })
})

describe('the reads of the lane', () => {
  const base = { on: true, permitted: true, settled: true, fromMs: FROM, toMs: TO, inbox: 'on' as const }
  it('reads nothing when it is not asked for, not permitted, not settled or without a range', () => {
    for (const off of [{ on: false }, { permitted: false }, { settled: false }, { fromMs: 0 }, { toMs: FROM }]) expect(laneReads({ ...base, ...off })).toEqual({ features: false, inbox: false })
  })
  it('reads the inbox only once the features say it is on', () => {
    expect(laneReads({ ...base, inbox: 'wait' })).toEqual({ features: true, inbox: false })
    expect(laneReads({ ...base, inbox: 'off' })).toEqual({ features: true, inbox: false })
    expect(laneReads({ ...base, inbox: 'aiOff' })).toEqual({ features: true, inbox: false })
    expect(laneReads(base)).toEqual({ features: true, inbox: true })
  })
})

describe('the lane asks again by itself', () => {
  const failure = (status: number) => ({ isAxiosError: true, message: 'x', response: { status } })
  it('every LANE_EVERY_MS, and not at all once the cluster refused it', () => {
    granted = true; limited = null
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    qc.setQueryData(['cluster-features', 'c1'], FEATURES_ON)
    renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(AlertLaneStrip, { on: true, cluster: 'c1', fromMs: FROM, toMs: TO })))))
    const every = (qc.getQueryCache().find({ queryKey: ['dashboards', 'alert-lane', 'c1'] })?.options as { refetchInterval?: unknown } | undefined)?.refetchInterval as (q: { state: { error: unknown } }) => number | false
    expect(typeof every).toBe('function')
    expect(every({ state: { error: null } })).toBeGreaterThan(0)
    expect(every({ state: { error: failure(502) } })).toBeGreaterThan(0)
    expect(every({ state: { error: failure(403) } })).toBe(false)
  })
})
