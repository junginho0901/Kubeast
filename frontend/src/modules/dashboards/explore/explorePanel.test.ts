import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { client } from '@/services/api/client'
import { panelRequests, runRequest } from '../queries'
import type { Dashboard } from '../model'
import { ADDED_HEIGHT, KINDS, freePanelName, kindFor, newDashboard, panelOf, slugOf, withPanelOnTop } from './explorePanel'

// Explore's query as a panel: drawn as the view draws it, read through the panels' own query routes, and saved as a
// document dashboards-service takes — the public JSON Schema of the model (services/dashboards-service-go/schema,
// generated from the Go model) and the rules model.Validate adds across fields.

const SERVICE = join(process.cwd(), '..', 'services', 'dashboards-service-go')
const SCHEMA = JSON.parse(readFileSync(join(SERVICE, 'schema', 'dashboard.v1alpha1.json'), 'utf8')) as { $defs: Record<string, Json> }
const EXAMPLE = JSON.parse(readFileSync(join(SERVICE, 'schema', 'examples', 'web-red.json'), 'utf8')) as Dashboard

type Json = Record<string, unknown>

// The keywords the schema uses (draft 2020-12): enough of a validator to say where a document leaves it.
function problems(value: unknown, schema: Json, path = '$'): string[] {
  if (typeof schema.$ref === 'string') return problems(value, SCHEMA.$defs[schema.$ref.replace('#/$defs/', '')], path)
  const out: string[] = []
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
  const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v)
  if (types.length && !types.some((t) => t === typeOf(value) || (t === 'number' && typeof value === 'number'))) return [`${path}: ${typeOf(value)} is not ${types.join('|')}`]
  if ('const' in schema && value !== schema.const) out.push(`${path}: not ${String(schema.const)}`)
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) out.push(`${path}: ${String(value)} is not one of the enum`)
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) out.push(`${path}: shorter than ${schema.minLength}`)
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) out.push(`${path}: ${value} does not match ${schema.pattern}`)
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) out.push(`${path}: below ${schema.minimum}`)
    if (typeof schema.maximum === 'number' && value > schema.maximum) out.push(`${path}: above ${schema.maximum}`)
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => out.push(...problems(v, schema.items as Json, `${path}[${i}]`)))
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Json
    const props = (schema.properties ?? {}) as Record<string, Json>
    for (const r of (schema.required ?? []) as string[]) if (!(r in o)) out.push(`${path}.${r}: required`)
    if (typeof schema.minProperties === 'number' && Object.keys(o).length < schema.minProperties) out.push(`${path}: fewer than ${schema.minProperties} entries`)
    const names = schema.propertyNames as Json | undefined
    for (const [k, v] of Object.entries(o)) {
      if (names?.pattern && !new RegExp(names.pattern as string).test(k)) out.push(`${path}.${k}: name does not match ${String(names.pattern)}`)
      if (k in props) out.push(...problems(v, props[k], `${path}.${k}`))
      else if (schema.additionalProperties === false) out.push(`${path}.${k}: a field the model does not have`)
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') out.push(...problems(v, schema.additionalProperties as Json, `${path}.${k}`))
    }
  }
  return out
}

// model.Validate's rules across fields: every panel placed once, within the 24 columns.
function placement(d: Dashboard): string[] {
  const placed: Record<string, number> = {}
  const items = [...(d.spec.layout.items ?? []), ...(d.spec.layout.rows ?? []).flatMap((r) => r.items ?? [])]
  const out: string[] = []
  for (const it of items) {
    placed[it.panel] = (placed[it.panel] ?? 0) + 1
    if (!(it.panel in d.spec.panels)) out.push(`${it.panel}: names no panel`)
    if (it.x + it.w > 24) out.push(`${it.panel}: past the grid`)
  }
  for (const name of Object.keys(d.spec.panels)) if (placed[name] !== 1) out.push(`${name}: placed ${placed[name] ?? 0} times`)
  return out
}

const valid = (d: Dashboard) => [...problems(d, { $ref: '#/$defs/Dashboard' }), ...placement(d)]

describe('the panel of a query', () => {
  it('draws PromQL in the kinds that draw numbers and LogQL as logs, each with its kind defaults', () => {
    expect(KINDS.prometheus).toEqual(['timeseries', 'table', 'stat', 'gauge', 'bargauge', 'heatmap', 'histogram', 'barchart', 'piechart'])
    expect(kindFor('loki', 'flamegraph')).toBe('logs')
    expect(kindFor('prometheus', 'flamegraph')).toBe('timeseries')
    expect(panelOf({ store: 'prometheus', expr: 'up', kind: 'stat' }, 'Up')).toEqual({
      kind: 'stat', title: 'Up', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
      options: { reduceOptions: { calcs: ['lastNotNull'] }, colorMode: 'value', graphMode: 'area', textMode: 'auto' },
    })
    expect(panelOf({ store: 'loki', expr: '{app="web"}', kind: 'logs' }, '', 812).ext).toEqual({ maxDataPoints: 812 })
    expect(panelOf({ store: 'prometheus', expr: 'up', kind: 'table' }, '').options).toBeUndefined()
  })

  it('asks as many points as the result was wide, whatever the panel frame measures', () => {
    const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
    const ctx = { cluster: 'kind-a', fromMs: FROM, toMs: FROM + 6 * 3_600_000, scope: { variables: [], fromMs: FROM, toMs: FROM + 6 * 3_600_000 }, utcOffsetSec: 0, screen: 'explore' as const }
    const panel = panelOf({ store: 'prometheus', expr: 'sum(rate(x[$__rate_interval]))', kind: 'timeseries' }, '', 720)
    const [wide] = panelRequests(panel, { ...ctx, widthPx: 1600 })
    const [narrow] = panelRequests(panel, { ...ctx, widthPx: 200 })
    expect(wide).toEqual(narrow)
    expect(wide).toMatchObject({ kind: 'prometheus', step: 30, expr: 'sum(rate(x[1m0s]))' })
  })
})

describe('what it reads', () => {
  const adapter = client.defaults.adapter
  afterEach(() => {
    client.defaults.adapter = adapter
  })

  it("goes through the panels' query routes with the cluster it ran on, never to a store's own address", async () => {
    const sent: { url: string; params: Record<string, unknown> }[] = []
    client.defaults.adapter = async (config) => {
      sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
      const data = String(config.url).includes('logsearch') ? { lines: [], truncated: false, bytes: 0 } : { available: true, results: [] }
      return { data, status: 200, statusText: 'OK', headers: {}, config }
    }
    const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
    const ctx = { cluster: 'kind-a', fromMs: FROM, toMs: FROM + 3_600_000, scope: { variables: [], fromMs: FROM, toMs: FROM + 3_600_000 }, widthPx: 1, screen: 'explore' as const }
    for (const q of [{ store: 'prometheus' as const, expr: 'up', kind: 'timeseries' }, { store: 'loki' as const, expr: '{app="web"} |= "x"', kind: 'logs' }]) {
      for (const r of panelRequests(panelOf(q, '', 600), ctx)) await runRequest(r)
    }
    // the module's query routes behind the gateway's /api/v1/obs/ (the query pool, or k8s-service with the pool off)
    expect(sent.map((s) => [s.url, s.params.cluster])).toEqual([['/obs/prometheus/query_range', 'kind-a'], ['/obs/logsearch/query', 'kind-a']])
    // 1 h over 600 points is 6 s, under the 15 s floor of a query naming no interval: a step of 15 s
    expect(sent[0].params).toMatchObject({ query: 'up', start: FROM / 1000, end: FROM / 1000 + 3600, step: 15 })
    expect(sent[1].params).toMatchObject({ q: '{app="web"} |= "x"', limit: 1000 })
    // Explore is no dashboard: its log read names none, and keeps the log search's minute and a row a read
    expect(sent[1].params).not.toHaveProperty('dashboard')
  })
})

describe('the documents it saves', () => {
  const panel = panelOf({ store: 'prometheus', expr: 'sum(rate(http_requests_total[5m])) by (code)', kind: 'timeseries' }, 'Requests by code')

  it('makes a new dashboard the model takes: the panel across the grid, on the cluster and range Explore read', () => {
    const d = newDashboard('Requests by code', 'kind-a', { from: 'now-6h', to: 'now' }, panel)
    expect(valid(d)).toEqual([])
    expect(d.metadata).toEqual({ name: 'requests-by-code', title: 'Requests by code', scope: { cluster: 'kind-a' } })
    expect(d.spec.layout.items).toEqual([{ panel: 'explore-1', x: 0, y: 0, w: 24, h: ADDED_HEIGHT }])
    // a title in Korean letters (written as escapes: test files hold no Hangul)
    expect(valid(newDashboard('\uB85C\uADF8 \uC624\uB958', '*', { from: 'now-1h', to: 'now' }, panelOf({ store: 'loki', expr: '{a="b"}', kind: 'logs' }, 'x')))).toEqual([])
  })

  it('names a dashboard from its title as the model names one', () => {
    expect(slugOf('CPU by Pod (prod)!')).toBe('cpu-by-pod-prod')
    expect(slugOf('\uD30C\uB4DC CPU')).toBe('cpu')
    expect(slugOf('\uB85C\uADF8\uB9CC')).toBe('explore')
    const long = slugOf(`${'a'.repeat(62)} b`)
    expect([long.length <= 63, /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(long)]).toEqual([true, true])
  })

  it('puts the panel at the top of an existing dashboard, every other panel and row moved down, nothing else changed', () => {
    const { dashboard, name } = withPanelOnTop(EXAMPLE, panel)
    expect(name).toBe('explore-1')
    expect(valid(EXAMPLE)).toEqual([])
    expect(valid(dashboard)).toEqual([])
    expect(dashboard.spec.layout.items?.[0]).toEqual({ panel: 'explore-1', x: 0, y: 0, w: 12, h: 8 })
    expect(dashboard.spec.layout.items?.slice(1)).toEqual(EXAMPLE.spec.layout.items?.map((it) => ({ ...it, y: it.y + 8 })))
    expect({ ...dashboard, spec: { ...dashboard.spec, panels: EXAMPLE.spec.panels, layout: EXAMPLE.spec.layout } }).toEqual(EXAMPLE)
    expect(dashboard.spec.panels[name]).toBe(panel)
    expect(EXAMPLE.spec.layout.items?.[0]).not.toMatchObject({ panel: 'explore-1' })

    const withRows: Dashboard = {
      ...EXAMPLE,
      spec: {
        ...EXAMPLE.spec,
        panels: { ...EXAMPLE.spec.panels, 'explore-1': panel },
        layout: { items: [{ panel: 'explore-1', x: 0, y: 0, w: 24, h: 4 }], rows: [{ title: 'More', y: 4, collapsed: true, items: Object.keys(EXAMPLE.spec.panels).map((p, i) => ({ panel: p, x: 0, y: 5 + i * 8, w: 24, h: 8 })) }] },
      },
    }
    const second = withPanelOnTop(withRows, panel)
    expect(second.name).toBe('explore-2')
    expect(valid(second.dashboard)).toEqual([])
    expect(second.dashboard.spec.layout.rows?.[0].y).toBe(12)
    expect(second.dashboard.spec.layout.rows?.[0].items?.map((it) => it.y)).toEqual(withRows.spec.layout.rows?.[0].items?.map((it) => it.y + 8))
    expect(freePanelName({ 'explore-1': 1, 'explore-2': 1 })).toBe('explore-3')
  })
})
