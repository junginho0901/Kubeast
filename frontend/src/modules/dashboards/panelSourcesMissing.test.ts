import { describe, expect, it } from 'vitest'

import { missingSourcesOf, storesThere, withoutSources } from './panelSources'
import { panelRequests, type PanelContext } from './queries'
import type { Panel } from './model'
import type { ObsSources } from '@/utils/obsSources'

const choice = (name: string, def = false) => ({ name, kind: 'loki', default: def, shared: false, nodeGraph: false })
const sources = (logs: 'on' | 'off' | 'unknown', names: string[]): ObsSources => ({
  logs: { state: logs, stores: ['loki'], readable: true, choices: names.map((n, i) => choice(n, i === 0)) },
  traces: { state: 'unknown', stores: [], readable: true, metricsQuery: false, nodeGraph: false, choices: [] },
  metrics: { state: 'unknown', namespaceLimited: false, shared: false, choices: [] },
}) as unknown as ObsSources

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  cluster: 'kind-a', fromMs: TO - 3_600_000, toMs: TO, widthPx: 720, logStore: 'loki',
  scope: { variables: [], fromMs: TO - 3_600_000, toMs: TO }, utcOffsetSec: 0, ...over,
})
const panel: Panel = {
  kind: 'logs', title: 'p',
  queries: [
    { refId: 'A', store: 'loki', source: 'audit', expr: '{app="x"}' },
    { refId: 'B', store: 'loki', source: 'app', expr: '{app="y"}' },
    { refId: 'C', store: 'loki', expr: '{app="z"}' },
  ],
}

describe('a query that names a store the cluster does not list (9-0 Q3)', () => {
  it('finds only the names the cluster answered it does not have', () => {
    expect([...missingSourcesOf(panel, sources('on', ['app', 'vl-main'])).entries()]).toEqual([['A', 'audit']])
    expect(missingSourcesOf(panel, sources('unknown', [])).size).toBe(0)
    // a signal with no store at all has none to read from, so there is no button for it (Y-4)
    expect(missingSourcesOf(panel, sources('off', [])).size).toBe(0)
  })

  it('counts a metrics query whose name the features do not list, and not one while the features are not in (Y-2)', () => {
    const prom: Panel = { kind: 'timeseries', title: 'p', queries: [{ refId: 'A', expr: 'up', source: 'prom-b' }, { refId: 'B', expr: 'up' }] }
    const withStores = { ...sources('on', []), metrics: { state: 'unknown', namespaceLimited: false, shared: false, choices: [choice('default', true)] } } as unknown as ObsSources
    expect([...missingSourcesOf(prom, withStores).entries()]).toEqual([['A', 'prom-b']])
    expect(missingSourcesOf(prom, sources('on', [])).size).toBe(0)
    expect(storesThere(prom, withStores, ['A'])).toEqual(['default'])
  })

  it('counts a hidden query an expression reads, and not a hidden one nothing reads (G-9)', () => {
    const p: Panel = {
      kind: 'logs', title: 'p',
      queries: [
        { refId: 'A', store: 'loki', source: 'audit', expr: '{a="b"}', hide: true },
        { refId: 'B', store: 'loki', source: 'audit2', expr: '{a="b"}', hide: true },
        { refId: 'C', expr: '', ext: { datasource: '__expr__', type: 'math', expression: '$A * 2' } },
      ],
    }
    expect([...missingSourcesOf(p, sources('on', ['app'])).keys()]).toEqual(['A'])
  })

  it('is not sent, and says which store it named', () => {
    const missing = missingSourcesOf(panel, sources('on', ['app']))
    const out = panelRequests(panel, ctx({ missingSources: missing }))
    const a = out.find((r) => r.refId === 'A')
    expect(a).toMatchObject({ kind: 'skipped', reason: 'sourceMissing', installed: 'audit' })
    expect(out.find((r) => r.refId === 'B')?.kind).toBe('logs')
    expect(out.find((r) => r.refId === 'C')?.kind).toBe('logs')
  })

  it('reads from the default store when the name is left out, and the panel itself is not changed', () => {
    const missing = missingSourcesOf(panel, sources('on', ['app']))
    const read = withoutSources(panel, new Set(missing.keys()))
    const a = panelRequests(read, ctx())[0]
    expect(a.kind).toBe('logs')
    expect('source' in a).toBe(false)
    expect(panel.queries?.[0].source).toBe('audit')
    expect(read.queries?.[1].source).toBe('app')
  })
})
