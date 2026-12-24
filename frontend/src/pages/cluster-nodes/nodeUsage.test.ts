import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { refreshList } from '@/hooks/useRefresh'
import { refusedDownCache } from '@/services/refusedDown'
import { heldRead } from '@/utils/aiContext/readFailure'
import { nodeMetricsNotRead } from '@/utils/aiContext/metricsNotRead'
import NodeTopUsageCard from './NodeTopUsageCard'
import { nodeUsageOf } from './usageRead'

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))

// The Nodes page's usage card: a Refresh reads the usage as the query's own read, so a refusal takes the usage down and
// says refused, and another failure keeps it with a line; the floating chat is told the same.

const err = (status: number) => ({ response: { status, data: { detail: `s${status}` } }, message: 'x' })
const KEY = ['cluster', 'node-metrics']
const USAGE = [{ name: 'node-old-1', cpu: '812m', memory: '3000Mi', cpu_percent: '40%', memory_percent: '50%' }]
const t = ((key: string, o?: { defaultValue?: string; [k: string]: unknown }) => (o?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? ''))) as never
const tr = (_k: string, fallback: string, o?: Record<string, unknown>) => fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? ''))

async function refreshed(status: number) {
  const qc = new QueryClient({ queryCache: refusedDownCache() })
  qc.setQueryData(KEY, USAGE)
  await refreshList(qc, KEY, async () => { throw err(status) }).catch(() => null)
  const s = qc.getQueryState(KEY)!
  return heldRead({ data: s.data as typeof USAGE | undefined, error: s.error, isError: s.status === 'error', errorUpdatedAt: s.errorUpdatedAt })
}
const card = (p: Partial<Parameters<typeof NodeTopUsageCard>[0]>) =>
  renderToStaticMarkup(createElement(NodeTopUsageCard, { metrics: undefined, metricsAvailable: true, isLoadingMetrics: false, isMetricsError: true, tr, ...p }))

describe('Refresh of the Nodes page reads the usage as the query', () => {
  it('a refusal takes the usage down and the card says refused, without the node names', async () => {
    const held = await refreshed(403)
    expect(held.data).toBeUndefined()
    expect(held.refused).toBeTruthy()
    const out = card({ metrics: held.data, refused: held.refused })
    expect(out).toContain('top-nodes-refused')
    expect(out).not.toContain('node-old-1')
    expect(out).not.toContain('Metrics unavailable')
  })

  it('another failure keeps the usage on the card with one line saying it failed', async () => {
    const held = await refreshed(502)
    expect(held.data).toEqual(USAGE)
    expect(held.failure?.reason).toContain('s502')
    const out = card({ metrics: held.data, failure: held.failure })
    expect(out).toContain('node-old-1')
    expect(out).toContain('top-nodes-refresh-failed')
    expect(out).toContain('s502')
  })

  it('a read that never answered says unavailable', () => {
    expect(card({})).toContain('Metrics unavailable')
  })
})

describe('what the floating chat is told of the usage', () => {
  const failure = { reason: 'boom', at: '2026-12-19T10:00:00.000Z' }
  it('a refusal, as the card says it', () => {
    const r = nodeMetricsNotRead(t, { refused: { reason: 'no grant' }, failure: null, error: err(403), hasData: false, unavailable: false })
    expect(r?.summary).toContain('You do not have permission')
    expect(r?.data).toHaveProperty('node_metrics_refused')
  })
  it('a failure that kept the usage says the refresh failed and that it is from the earlier read', () => {
    const r = nodeMetricsNotRead(t, { refused: null, failure, error: err(502), hasData: true, unavailable: false })
    expect(r?.summary).toContain('Refresh failed at')
    expect(r?.data).toMatchObject({ node_metrics_failed: { status: 502 }, kept_from_earlier_read: true })
  })
  it('a read that never answered says it failed; no metrics-server says that; a whole read says nothing', () => {
    expect(nodeMetricsNotRead(t, { refused: null, failure: null, error: err(502), hasData: false, unavailable: false })?.data).toHaveProperty('node_metrics_failed')
    expect(nodeMetricsNotRead(t, { refused: null, failure: null, error: err(404), hasData: false, unavailable: true })?.data).toEqual({ metrics_unavailable: true })
    expect(nodeMetricsNotRead(t, { refused: null, failure: null, error: null, hasData: true, unavailable: false })).toBeNull()
  })
  it('a 502 behind an answer with no rows says the read failed, as the card does, not that the usage was kept', () => {
    const r = nodeMetricsNotRead(t, { refused: null, failure, error: err(502), hasData: false, unavailable: false })
    expect(r?.data).toHaveProperty('node_metrics_failed')
    expect(r?.data).not.toHaveProperty('kept_from_earlier_read')
  })
})

describe('what the page takes of the usage read', () => {
  const rows = USAGE
  it('a cluster that stopped serving metrics shows no usage, the rows read before included', () => {
    expect(nodeUsageOf({ data: rows, refused: false, notServed: true })).toEqual({ metrics: undefined, hasUsage: false, notRead: true })
  })
  it('an empty answer and a read on its way give the chat no counts; rows do', () => {
    expect(nodeUsageOf({ data: [], refused: false, notServed: false }).notRead).toBe(true)
    expect(nodeUsageOf({ data: undefined, refused: false, notServed: false }).notRead).toBe(true)
    expect(nodeUsageOf({ data: rows, refused: false, notServed: false })).toEqual({ metrics: rows, hasUsage: true, notRead: false })
    expect(nodeUsageOf({ data: rows, refused: true, notServed: false }).notRead).toBe(true)
  })
})
