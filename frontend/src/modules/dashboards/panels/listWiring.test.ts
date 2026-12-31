import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./consoleReads', async (orig) => ({ ...(await orig<typeof import('./consoleReads')>()), readTimeline: vi.fn(), readCalls: vi.fn() }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))

import en from '@/i18n/locales/en.json'
import type { AlertInboxItem } from '@/services/api/alertInbox'
import type { TimelineEvent, TimelineResult } from '@/services/api/types'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { panelsLive, refreshedOnPress } from '../timeRange'
import PanelFrame from '../PanelFrame'
import AlertListPanel from './AlertListPanel'
import AnnoListPanel from './AnnoListPanel'
import { annoRows } from './annoList'
import { alertListFilters, alertListOptions, annoCut, annoHours, annoListOptions, annoReadLimit } from './listKinds'

// What the list panels are wired to: the range of an annotation list read back from now (and what it says of events it
// did not read), the Refresh press reading the list panels again, and the dashboard's refresh reaching each panel's own timer.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
afterEach(() => vi.useRealTimers())
const draw = (el: ReactElement): string => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, el)))

const M = 60_000
const H = 3_600_000
const NOW = Date.parse('2026-12-09T12:00:00Z')
const ev = (atMs: number, i: number): TimelineEvent => ({
  timestamp: new Date(atMs).toISOString(), type: 'Normal', reason: `R${i}`, message: 'm', source: 's',
  resource: { kind: 'Pod', name: `p${i}`, namespace: 'web' }, involved_object: { kind: 'Pod', name: `p${i}`, namespace: 'web' },
  count: 1, first_seen: new Date(atMs).toISOString(), last_seen: new Date(atMs).toISOString(),
})
// what the timeline route answers: every event since now-hours counted (events_matching), the newest `limit` kept
const server = (all: TimelineEvent[], hours: number, limit: number): TimelineResult => {
  const since = all.filter((e) => Date.parse(e.last_seen) >= NOW - hours * H).sort((a, b) => Date.parse(b.last_seen) - Date.parse(a.last_seen))
  const kept = since.slice(0, limit)
  return { events: kept, rollout_history: [], summary: { total_events: since.length, events_shown: kept.length, events_matching: since.length, normal_count: since.length, warning_count: 0, time_range: { start: '', end: '' } } }
}
const emptyResult = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }

// The panel reads under the key of the hours and limit the panel itself works out from the clock, so the answer put there
// is found only when the panel counts back from now.
function drawRange(fromMs: number, toMs: number, all: TimelineEvent[]) {
  const panel = { kind: 'annolist', options: { limit: 10, onlyInTimeRange: true, showRollouts: false } } as Panel
  const opts = annoListOptions(panel)
  const hours = annoHours(opts, fromMs, NOW)
  const limit = annoReadLimit(opts, toMs, NOW)
  const answer = server(all, hours, limit)
  vi.useFakeTimers({ now: NOW })
  const client = new QueryClient()
  client.setQueryData(['dashboards', 'annolist', 'c', hours, opts.type, limit], answer)
  const html = draw(createElement(QueryClientProvider, { client }, createElement(AnnoListPanel, { panel, title: 't', result: emptyResult, fromMs, toMs, cluster: 'c', active: true })))
  vi.useRealTimers()
  return { html, hours, limit, rows: annoRows(answer, opts, fromMs, toMs).length }
}

describe('an annotation list over a past range', () => {
  it('reads 500 for a range that ended half an hour ago, so newer events do not take the places of those in it', () => {
    const all = [...Array.from({ length: 20 }, (_, i) => ev(NOW - (i + 1) * M, i)), ...Array.from({ length: 10 }, (_, i) => ev(NOW - (40 + i * 5) * M, 100 + i))]
    const r = drawRange(NOW - 90 * M, NOW - 30 * M, all)
    expect(r.hours).toBe(2)
    expect(r.limit).toBe(500)
    expect(r.rows).toBe(10)
    expect(r.html).toContain('annolist-row')
    expect(r.html).not.toContain('annolist-none')
  })

  it('says what it could not read when 500 events newer than the range leave none of it', () => {
    const all = [...Array.from({ length: 600 }, (_, i) => ev(NOW - (i + 1) * 10_000, i)), ...Array.from({ length: 5 }, (_, i) => ev(NOW - 3 * H + i * M, 1000 + i))]
    const r = drawRange(NOW - 4 * H, NOW - 2 * H, all)
    expect(r.rows).toBe(0)
    expect(r.html).toContain('annolist-cut')
    expect(r.html).toContain('Newest 500 of 605 events')
    expect(r.html).not.toContain('annolist-none')
  })

  it('lists the range when the events newer than it are few', () => {
    const all = [...Array.from({ length: 100 }, (_, i) => ev(NOW - (i + 1) * 10_000, i)), ...Array.from({ length: 5 }, (_, i) => ev(NOW - 3 * H + i * M, 1000 + i))]
    const r = drawRange(NOW - 4 * H, NOW - 2 * H, all)
    expect(r.rows).toBe(5)
    expect(r.html).not.toContain('annolist-none')
  })

  it('still says "nothing happened" when nothing was left out', () => {
    const r = drawRange(NOW - 4 * H, NOW - 2 * H, [ev(NOW - 10 * M, 1)])
    expect(r.rows).toBe(0)
    expect(r.html).toContain('annolist-none')
    expect(r.html).not.toContain('annolist-cut')
  })
})

describe('what a range list asks and says', () => {
  const opts = annoListOptions({ kind: 'annolist', options: { limit: 10, onlyInTimeRange: true } } as Panel)
  it('reads the long list once the range ended more than a minute ago, and not for a range that ends now', () => {
    expect(annoReadLimit(opts, NOW - 61_000, NOW)).toBe(500)
    expect(annoReadLimit(opts, NOW - 59_000, NOW)).toBe(10)
    expect(annoReadLimit(opts, NOW, NOW)).toBe(10)
    expect(annoReadLimit({ ...opts, onlyInTimeRange: false }, NOW - 5 * H, NOW)).toBe(10)
  })

  it('says the cut when events were left out of a past read or no row was left, and nothing for a list that fills its own limit', () => {
    const sum = { events_shown: 500, events_matching: 900 }
    expect(annoCut(opts, 500, 3, sum)).toEqual({ shown: 500, total: 900 })
    expect(annoCut(opts, 10, 0, sum)).toEqual({ shown: 500, total: 900 })
    expect(annoCut(opts, 10, 10, sum)).toBeUndefined()
    expect(annoCut(opts, 500, 3, { events_shown: 5, events_matching: 5 })).toBeUndefined()
    expect(annoCut(opts, 500, 0, undefined)).toBeUndefined()
    expect(annoCut({ ...opts, onlyInTimeRange: false }, 500, 0, sum)).toBeUndefined()
  })
})

describe('a range that ends where the dashboard resolved now', () => {
  const panel = { kind: 'annolist', options: { limit: 10, onlyInTimeRange: true, showRollouts: false } } as Panel
  const opts = annoListOptions(panel)
  const from = NOW - H
  const resolved = NOW - 5 * M
  const drawAt = (clockMs: number, nowMs: number | undefined, key: [number, number], answer: TimelineResult) => {
    vi.useFakeTimers({ now: clockMs })
    const client = new QueryClient()
    client.setQueryData(['dashboards', 'annolist', 'c', key[0], opts.type, key[1]], answer)
    const html = draw(createElement(QueryClientProvider, { client }, createElement(AnnoListPanel, { panel, title: 't', result: emptyResult, fromMs: from, toMs: resolved, cluster: 'c', active: true, nowMs })))
    vi.useRealTimers()
    return html
  }
  const answer = server(Array.from({ length: 4 }, (_, i) => ev(resolved - (i + 1) * M, i)), 2, 10)

  it('reads 10 whatever the clock says a minute after the dashboard resolved it, so the key does not flip between ticks', () => {
    // 61 s after the tick the range still ends where the dashboard says now is: the key stays [hours, 10]
    const hours = annoHours(opts, from, resolved + 61_000)
    expect(drawAt(resolved + 61_000, resolved, [hours, 10], answer)).toContain('annolist-row')
    // without the dashboard's moment the clock decides and the key is the 500 one (nothing is cached under [hours, 10])
    expect(drawAt(resolved + 61_000, undefined, [hours, 10], answer)).toContain('panel-waiting')
  })

  it('says rows were left out when fewer than the list holds came', () => {
    const cut = annoCut(opts, 10, 2, { events_shown: 10, events_matching: 13 })
    expect(cut).toEqual({ shown: 10, total: 13 })
    expect(annoCut(opts, 10, 10, { events_shown: 10, events_matching: 13 })).toBeUndefined()
  })
})

describe('Refresh and the list panels', () => {
  it('a press on Refresh reads the lists and the graph again as well as the queries', () => {
    for (const part of ['query', 'logs', 'variable', 'variables', 'alertlist', 'dashlist', 'recent', 'annolist', 'nodegraph', 'issues']) expect(refreshedOnPress(['dashboards', part, 'x'])).toBe(true)
    expect(refreshedOnPress(['dashboards', 'exemplars', 'x'])).toBe(false)
    expect(refreshedOnPress(['other', 'alertlist'])).toBe(false)
  })

  it('the lists ask on their own only while the refresh is set and not paused', () => {
    expect(panelsLive(30, false)).toBe(true)
    expect(panelsLive(30, true)).toBe(false)
    expect(panelsLive(0, false)).toBe(false)
  })
})

const alert = (id: string): AlertInboxItem => ({
  id, cluster: 'c', fingerprint: id, alertname: `Alert ${id}`, severity: 'critical', namespace: 'web', labels: {}, summary: '', status: 'firing',
  starts_at: '2026-12-09T00:00:00Z', resolved_at: null, first_received_at: '', last_received_at: '', received_count: 1, acknowledged: false, acked_by: '', acked_at: null,
  assignee: '', done: false, done_by: '', done_at: null, investigation: null,
})

describe('the alert list panel', () => {
  const panel = { kind: 'alertlist', options: { maxItems: 3 } } as Panel
  const filters = alertListFilters(alertListOptions(panel), 'c')

  it('keeps the first maxItems of the firing and stale reads together', () => {
    const client = new QueryClient()
    client.setQueryData(['dashboards', 'alertlist', filters], { items: Array.from({ length: 6 }, (_, i) => alert(`a${i}`)), total: 6 })
    const html = draw(createElement(QueryClientProvider, { client }, createElement(AlertListPanel, { panel, title: 't', result: emptyResult, fromMs: 0, toMs: 0, cluster: 'c', active: true })))
    expect(html.match(/data-testid="alertlist-row"/g)).toHaveLength(3)
  })

  const timer = (live: boolean | undefined, via: 'panel' | 'frame') => {
    const client = new QueryClient()
    const wrap = (el: ReactElement) => draw(createElement(QueryClientProvider, { client }, el))
    if (via === 'panel') wrap(createElement(AlertListPanel, { panel, title: 't', result: emptyResult, fromMs: 0, toMs: 0, cluster: 'c', active: false, live }))
    else wrap(createElement(PanelFrame, { name: 'p', panel, title: 't', ctx: { cluster: 'c', fromMs: 0, toMs: 1, scope: { variables: [], fromMs: 0, toMs: 1 }, utcOffsetSec: 0, live } }))
    const query = client.getQueryCache().findAll().find((q) => q.queryKey[1] === 'alertlist')
    return (query?.options as { refetchInterval?: unknown } | undefined)?.refetchInterval
  }

  it('asks on a timer while the dashboard refreshes and on none while it does not', () => {
    expect(timer(false, 'panel')).toBe(false)
    expect(typeof timer(true, 'panel')).toBe('function')
  })

  it('the panel frame hands the dashboard\'s refresh to the panel', () => {
    expect(timer(false, 'frame')).toBe(false)
    expect(typeof timer(true, 'frame')).toBe('function')
  })
})
