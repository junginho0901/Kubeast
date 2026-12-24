import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { client } from '@/services/api/client'
import { resetSessionState } from '@/services/auth'
import { clearQuiet, isQuiet, quietKey } from './logWindows'
import { panelRequests, runRequest, type PanelContext, type PanelRequest } from './queries'

// G2: a stream too quiet to fill a logs panel is read in windows once, then whole, so a refresh is one read again.

const adapter = client.defaults.adapter
beforeEach(clearQuiet)
afterEach(() => {
  client.defaults.adapter = adapter
})

const END = Date.UTC(2026, 11, 4, 0, 0, 0)
const HOUR = 3_600_000
const ctx = (): PanelContext => ({
  cluster: 'kind-a', fromMs: END - 24 * HOUR, toMs: END, widthPx: 600, scope: { variables: [], fromMs: END - 24 * HOUR, toMs: END }, utcOffsetSec: 0, logStore: 'loki',
})
const panel = { kind: 'logs' as const, queries: [{ refId: 'A', store: 'loki', expr: '{app="quiet"}' }] }

function logsRequest(): Extract<PanelRequest, { kind: 'logs' }> {
  const [r] = panelRequests(panel, ctx())
  if (r.kind !== 'logs') throw new Error(`a logs panel made a ${r.kind} request`)
  return r
}

function store(perRead: (call: number) => number): { sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = []
  client.defaults.adapter = async (config) => {
    const call = sent.length
    sent.push({ ...(config.params as Record<string, unknown>) })
    const n = Math.min(perRead(call), Number((config.params as Record<string, unknown>).limit))
    const lines = Array.from({ length: n }, (_, i) => ({ ts: new Date(END - i).toISOString(), namespace: 'n', pod: 'p', container: 'c', line: 'x' }))
    return { data: { lines, truncated: false, bytes: 1 }, status: 200, statusText: 'OK', headers: {}, config }
  }
  return { sent }
}

describe('a quiet stream', () => {
  it('is read window by window the first time, then as one read of the whole range', async () => {
    const s = store(() => 2)
    const r = logsRequest()
    await runRequest(r)
    expect(s.sent.length).toBeGreaterThan(1)
    const first = s.sent.length
    expect(isQuiet(quietKey(r.cluster, r.source, r.expr, r.limit))).toBe(true)
    const second = await runRequest(r)
    expect(s.sent.length - first).toBe(1)
    expect(new Date(String(s.sent.at(-1)?.start)).getTime()).toBe(END - 24 * HOUR)
    expect(second.logs).toHaveLength(2)
  })

  it('goes back to windows once a read of it fills the limit', async () => {
    let busy = false
    const s = store(() => (busy ? 5000 : 2))
    const r = logsRequest()
    await runRequest(r)
    await runRequest(r)
    busy = true
    const before = s.sent.length
    const filled = await runRequest(r)
    // the whole read filled the panel: one read, and the stream is not noted as quiet any more
    expect(s.sent.length - before).toBe(1)
    expect(filled.logs).toHaveLength(r.limit)
    const again = s.sent.length
    await runRequest(r)
    expect(new Date(String(s.sent[again].start)).getTime()).toBe(END - 15 * 60_000)
  })

  it('is forgotten with the sign-in', async () => {
    store(() => 2)
    const r = logsRequest()
    await runRequest(r)
    expect(isQuiet(quietKey(r.cluster, r.source, r.expr, r.limit))).toBe(true)
    resetSessionState()
    expect(isQuiet(quietKey(r.cluster, r.source, r.expr, r.limit))).toBe(false)
  })
})
