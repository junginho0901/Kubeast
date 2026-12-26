import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  q: { range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() },
  t: { tags: vi.fn() },
}))
vi.mock('../api', () => ({ queryApi: api.q, traceApi: api.t, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { contextAt, type CompletionContext } from './completion'
import { completionSource, type CachedRead } from './source'

// The query client keeps an answer a minute and a failure not at all; the source keeps a failure inside the read, so the
// same refusal is asked once a minute, not once a keystroke.

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const week = 7 * 86_400_000
const cache = (): CachedRead => {
  const kept = new Map<string, Promise<unknown>>()
  return (key, read) => {
    const k = JSON.stringify(key)
    if (!kept.has(k)) {
      // as the query client does: an answer is kept, a read that rejects is not
      const p = read()
      p.catch(() => kept.delete(k))
      kept.set(k, p)
    }
    return kept.get(k) as Promise<never>
  }
}
const ctxOf = (marked: string) => {
  const caret = marked.indexOf('|')
  return contextAt('prometheus', marked.slice(0, caret) + marked.slice(caret + 1), caret) as CompletionContext
}

beforeEach(() => {
  for (const f of [...Object.values(api.q), api.t.tags]) f.mockReset()
})

describe('a refused read is kept as an answer is', () => {
  it('asks the trace store\'s names once for the keystrokes of a minute, and says why each time', async () => {
    api.t.tags.mockRejectedValue({ response: { data: { detail: 'range too long' } } })
    const names = completionSource({ store: 'tempo', cluster: 'kind-a', fromMs: FROM, toMs: FROM + week, read: cache() }).traceNames!
    for (let i = 0; i < 4; i++) expect(await names.tagNames('span')).toEqual({ names: [], failed: 'range too long' })
    expect(api.t.tags).toHaveBeenCalledTimes(1)
  })

  it('asks the trace store for a day at most, whatever range the screen shows', async () => {
    api.t.tags.mockResolvedValue({ scopes: { span: ['a'] } })
    await completionSource({ store: 'tempo', cluster: 'kind-a', fromMs: Date.now() - week, toMs: Date.now(), read: cache() }).traceNames!.tagNames('span')
    expect(api.t.tags.mock.calls[0][1]).toMatchObject({ scope: 'span', since: '86400s' })
    api.t.tags.mockClear()
    await completionSource({ store: 'tempo', cluster: 'kind-b', fromMs: Date.now() - 3_600_000, toMs: Date.now(), read: cache() }).traceNames!.tagNames('span')
    expect(api.t.tags.mock.calls[0][1]).toMatchObject({ since: '3600s' })
  })

  it('does the same for PromQL\'s label names', async () => {
    api.q.labels.mockRejectedValue(new Error('prometheus is down'))
    const s = completionSource({ store: 'prometheus', cluster: 'kind-a', fromMs: FROM, toMs: FROM + 3_600_000, read: cache() })
    for (let i = 0; i < 3; i++) expect((await s.suggest(ctxOf('up{po|'))).failed).toBe('prometheus is down')
    expect(api.q.labels).toHaveBeenCalledTimes(1)
  })
})
