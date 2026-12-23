import { describe, expect, it } from 'vitest'

import type { ClusterFeatures } from '@/services/api/types'
import { consoleLineTraceId, traceReadsServed, type LinkAnswer } from './signalLinks'

// A grant limited to namespaces on a pool with namespaceScope off is not served trace reads: the console's log line
// Trace link and the Pod drawer's Traces keep the configured trace backend's links for that person.

const on: ClusterFeatures = { prometheus: { enabled: true }, modules: { enabled: ['console', 'dashboards'] }, traceStore: { enabled: true, clusters: ['kind-a'] } }
const id = 'ab12'.repeat(8)
const answer = (traces: LinkAnswer['traces']) => async () => ({ mode: 'auto', kind: 'podToTraces', traces }) as LinkAnswer

describe('whether the pool serves the trace reads of a person', () => {
  it('is yes for a grant of the whole cluster without asking', async () => {
    let asked = 0
    const ask = async () => {
      asked++
      return { mode: 'auto', kind: 'podToTraces' } as LinkAnswer
    }
    expect(await traceReadsServed('kind-a', null, ask)).toBe(true)
    expect(await traceReadsServed('kind-a', [], ask)).toBe(true)
    expect(asked).toBe(0)
  })

  it('is no only when the pool names namespaceScope as the reason, asked with a namespace of the grant', async () => {
    const seen: Record<string, string | string[]>[] = []
    const ask = async (_c: string, _k: string, params: Record<string, string | string[]>) => {
      seen.push(params)
      return answer({ on: false, reason: 'your grant is limited to namespaces (modules.dashboards.queryPool.namespaceScope)' })()
    }
    expect(await traceReadsServed('kind-a', ['apps', 'web'], ask)).toBe(false)
    expect(seen[0].namespace).toBe('apps')
    expect(await traceReadsServed('kind-a', ['apps'], answer({ on: true, query: '{}' }))).toBe(true)
    expect(await traceReadsServed('kind-a', ['apps'], answer({ on: false, reason: 'the query pool reads no traces of this cluster (features.traceStore)' }))).toBe(true)
    expect(
      await traceReadsServed('kind-a', ['apps'], async () => {
        throw new Error('network')
      }),
    ).toBe(true)
  })

  it('takes the console line back to the configured backend when it is not served', () => {
    expect(consoleLineTraceId(on, 'kind-a', id, false)).toBeNull()
    expect(consoleLineTraceId(on, 'kind-a', id, true)).toBe(id)
    expect(consoleLineTraceId(on, 'kind-a', id)).toBe(id)
  })
})
