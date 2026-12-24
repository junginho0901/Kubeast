import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import { addDashboardsStrings } from './strings'
import { ReadNote } from './PanelFrame'
import { panelShown, panelState, storeNotConfigured } from './panelState'
import { missingStoreOf, storesAbsent } from './panelSources'
import { kindsOffered, storeChoicesFor, storeMissing } from './edit/panel/sourceChoices'
import { DRAWN_KINDS, type Panel } from './model'
import { panelRequests } from './queries'

// A cluster with no log store or trace store: a stored panel that reads it says so in one grey line, with no red sign
// and nothing to try again; a trace ID is not "not in the store" there.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const notFound = (detail: string) => Object.assign(new Error('x'), { response: { status: 404, data: { detail } } })
const read = (error: unknown) => ({ result: null, loading: false, refreshing: false, unavailable: false, error })
const draw = (panel: Panel, error: unknown, extra: { traceStore?: string; storeAbsent?: boolean } = {}) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel, read: read(error), onQueries: () => {}, ...extra })))

const input = (over: Partial<ObsInput> = {}): ObsInput => ({ cluster: 'c1', features: { prometheus: { enabled: true } }, prometheus: { available: true }, permissionsReady: true, can: () => true, ...over })

describe('a log store the cluster does not have', () => {
  const panel = { kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="x"}' }] } as Panel
  it('is a quiet line, with no retry and no red text', () => {
    const html = draw(panel, notFound('log search is not configured for this cluster'))
    expect(html).toContain('data-testid="panel-no-store"')
    expect(html).toContain('data-store="logs"')
    expect(html).toContain('This cluster has no log store.')
    expect(html).not.toContain('data-testid="panel-retry"')
    expect(html).not.toContain('data-testid="panel-error"')
    expect(html).not.toContain('not configured')
  })
})

describe('a trace store the cluster does not have', () => {
  const panel = { kind: 'traces', queries: [{ refId: 'A', store: 'tempo', expr: 'abcdef0123456789abcdef0123456789' }] } as Panel
  it('says no store, not that the trace is missing, even when the answer is a bare 404', () => {
    const html = draw(panel, notFound('trace not found'), { traceStore: 'tempo', storeAbsent: true })
    expect(html).toContain('data-testid="panel-no-store"')
    expect(html).toContain('data-store="traces"')
    expect(html).not.toContain('panel-trace-not-found')
    expect(html).not.toContain('This trace is not in')
    expect(html).not.toContain('data-testid="panel-retry"')
  })
  it('still says the trace is missing where the store is there', () => {
    const html = draw(panel, notFound('trace not found'), { traceStore: 'tempo' })
    expect(html).toContain('data-testid="panel-trace-not-found"')
    expect(html).not.toContain('panel-no-store')
  })
})

describe('panelState', () => {
  it('knows the server words of a store that is not set up, and only a 404 with them', () => {
    expect(storeNotConfigured(notFound('trace store is not configured for this cluster'))).toBe(true)
    expect(storeNotConfigured(notFound('log search is not configured for this cluster'))).toBe(true)
    expect(storeNotConfigured(notFound('trace not found'))).toBe(false)
    expect(storeNotConfigured(Object.assign(new Error('x'), { response: { status: 500, data: { detail: 'log search is not configured for this cluster' } } }))).toBe(false)
    expect(panelState(read(notFound('log search is not configured for this cluster')))).toBe('no_store')
    expect(panelState(read(notFound('trace not found')))).toBe('failed')
    expect(panelState(read(notFound('trace not found')), true)).toBe('no_store')
  })
  it('says no store for a cluster with none before anything was asked, with no error to read it from', () => {
    const none = { result: { frames: [], moreSeries: 0, logs: [] } as never, loading: false, refreshing: false, unavailable: false }
    expect(panelState(none, true)).toBe('no_store')
    expect(panelState(none, false)).toBe('no_data')
  })
})

describe('a panel whose queries read stores the cluster lacks, and others', () => {
  const ctx = { cluster: 'c1', fromMs: 0, toMs: 3_600_000, widthPx: 600, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } }
  const mixed = { kind: 'timeseries', queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({app="x"}[1m]))' }, { refId: 'B', expr: 'up' }, { refId: 'C', store: 'tempo', expr: '{}' }] } as Panel

  it('skips each query of an absent store and sends the others', () => {
    const out = panelRequests(mixed, { ...ctx, storesOff: { logs: true, traces: true } })
    expect(out.map((r) => [r.refId, r.kind])).toEqual([['A', 'skipped'], ['B', 'prometheus'], ['C', 'skipped']])
    expect(out[0]).toMatchObject({ reason: 'storeOff', store: 'loki' })
  })
  it('sends every query while the cluster has the stores, or has not said', () => {
    const off = (r: { kind: string; reason?: string }) => r.kind === 'skipped' && r.reason === 'storeOff'
    expect(panelRequests(mixed, { ...ctx, storesOff: { logs: false, traces: false } }).filter(off)).toEqual([])
    expect(panelRequests(mixed, ctx).filter(off)).toEqual([])
  })
  it('tells the floating chat the panel\'s own queries when none was sent for want of a store', () => {
    const panel = { kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="x"}' }] } as Panel
    const empty = { result: { frames: [], moreSeries: 0, logs: [] } as never, loading: false, refreshing: false, unavailable: false }
    expect(panelShown(empty, 'T', 'logs', [], panel, true)).toMatchObject({ state: 'no_store', queries: [{ ref: 'A', source: 'loki', expr: '{app="x"}' }] })
  })
  it('names the store of the first query the panel lists when the server said nothing', () => {
    expect(missingStoreOf({ kind: 'timeseries', queries: [{ refId: 'A', store: 'loki' }, { refId: 'B', store: 'tempo' }] } as Panel, undefined)).toBe('logs')
    expect(missingStoreOf({ kind: 'timeseries', queries: [{ refId: 'A', store: 'tempo' }, { refId: 'B', store: 'loki' }] } as Panel, undefined)).toBe('traces')
  })
})

describe('what the cluster lacks, for a panel and the editor', () => {
  const none = obsSourcesOf(input())
  const all = obsSourcesOf(input({ features: { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: ['c1'] }, traceStore: { enabled: true, clusters: ['c1'] }, alertStore: { enabled: true, clusters: ['c1'] }, callGraph: { enabled: true } } }))
  const logsPanel = { kind: 'logs', queries: [{ refId: 'A', store: 'loki' }] } as Panel
  const mixed = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus' }, { refId: 'B', store: 'loki' }] } as Panel

  it('reads a panel as absent only when every shown query reads a store that is not there', () => {
    expect(storesAbsent(logsPanel, none)).toBe(true)
    expect(storesAbsent(logsPanel, all)).toBe(false)
    expect(storesAbsent(mixed, none)).toBe(false)
    expect(storesAbsent(logsPanel, obsSourcesOf(input({ features: undefined })))).toBe(false)
  })

  it('names the missing store from the server words, else from the panel', () => {
    expect(missingStoreOf(logsPanel, notFound('trace store is not configured for this cluster'))).toBe('traces')
    expect(missingStoreOf(logsPanel, notFound('x'))).toBe('logs')
  })

  it('offers a new query only the stores the cluster has, and keeps the one it holds', () => {
    expect(storeChoicesFor(none)).toEqual(['prometheus'])
    expect(storeChoicesFor(none, 'loki')).toEqual(['prometheus', 'loki'])
    expect(storeChoicesFor(all)).toEqual(['prometheus', 'loki', 'tempo'])
    expect(storeChoicesFor(obsSourcesOf(input({ features: undefined })))).toEqual([])
    expect(storeMissing(none, 'loki')).toBe('logs')
    expect(storeMissing(all, 'loki')).toBeNull()
    expect(storeMissing(obsSourcesOf(input({ features: undefined })), 'loki')).toBeNull()
  })

  it('drops the kinds that read a missing store from the list, but not the one in use', () => {
    const withoutAny = kindsOffered(none, DRAWN_KINDS, 'timeseries')
    for (const k of ['logs', 'traces', 'alertlist']) expect(withoutAny).not.toContain(k)
    expect(withoutAny).toContain('timeseries')
    expect(kindsOffered(none, DRAWN_KINDS, 'logs')).toContain('logs')
    expect(kindsOffered(all, DRAWN_KINDS, 'timeseries')).toEqual([...DRAWN_KINDS])
  })

  it('offers the node graph kind only where the call graph is on, and keeps one the panel holds', () => {
    const noGraph = obsSourcesOf(input({ features: { prometheus: { enabled: true }, callGraph: { enabled: false } } }))
    const unknown = obsSourcesOf(input({ features: undefined }))
    expect(kindsOffered(noGraph, DRAWN_KINDS, 'timeseries')).not.toContain('nodeGraph')
    expect(kindsOffered(unknown, DRAWN_KINDS, 'timeseries')).not.toContain('nodeGraph')
    expect(kindsOffered(noGraph, DRAWN_KINDS, 'nodeGraph')).toContain('nodeGraph')
    expect(kindsOffered(all, DRAWN_KINDS, 'timeseries')).toContain('nodeGraph')
  })
})

describe('a read the server refused with 409', () => {
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }] } as Panel
  const drawn = (status: number) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel, read: { ...read(Object.assign(new Error('x'), { response: { status, data: { detail: 'why' } } })), retry: () => {} } })))
  it('offers no retry, which would be refused again', () => {
    expect(drawn(409)).toContain('data-testid="panel-error"')
    expect(drawn(409)).not.toContain('data-testid="panel-retry"')
    expect(drawn(500)).toContain('data-testid="panel-retry"')
  })
})
