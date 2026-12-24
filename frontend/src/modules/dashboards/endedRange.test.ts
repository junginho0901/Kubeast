import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import AlertLaneStrip from './AlertLaneStrip'
import { endedRangeEnd } from './timeRange'
import { useAnnotations } from './useAnnotations'

vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => undefined }) }))

const NOW = Date.parse('2026-12-02T10:00:00Z')
const END = Date.parse('2026-12-01T23:59:59Z')
const DAY = 86_400_000

const keys = (read: () => void, part: string): string[] => {
  const qc = new QueryClient()
  const Probe = () => {
    read()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
  return qc.getQueryCache().findAll({ queryKey: ['dashboards', part] }).map((q) => q.queryHash)
}

const laneKeys = (endedAt: number): string[] => {
  const qc = new QueryClient()
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(AlertLaneStrip, { on: true, cluster: 'c', fromMs: END - DAY, toMs: END, live: false, endedAt }))))
  return qc.getQueryCache().findAll({ queryKey: ['dashboards', 'alert-lane'] }).map((q) => q.queryHash)
}

describe('a rounded range that has ended and then moves, as "yesterday" at midnight', () => {
  it('has an end of its own only while it is such a range', () => {
    expect(endedRangeEnd(true, 'now-1d/d', END, NOW)).toBe(END)
    expect(endedRangeEnd(true, 'now/d', NOW + 3_600_000, NOW)).toBe(0)
    expect(endedRangeEnd(true, 'now-1h', END, NOW)).toBe(0)
    expect(endedRangeEnd(false, '2026-12-01T00:00:00/x', END, NOW)).toBe(0)
  })

  it('reads the alert lane again when it moves, and not while it stays', () => {
    expect(laneKeys(END)).toEqual(laneKeys(END))
    expect(laneKeys(END)).not.toEqual(laneKeys(END + DAY))
  })

  it('keeps the lane while its range moves, and never shows one cluster the alerts of another', () => {
    const shown = (cluster: string, endedAt: number) => {
      const qc = new QueryClient()
      renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(AlertLaneStrip, { on: true, cluster, fromMs: END - DAY, toMs: END, live: false, endedAt }))))
      const q = qc.getQueryCache().findAll({ queryKey: ['dashboards', 'alert-lane'] })[0]
      return { qc, options: { ...q.options, queryKey: q.queryKey, queryFn: () => new Promise<never>(() => {}), enabled: true } }
    }
    const before = shown('a', END)
    before.qc.setQueryData(before.options.queryKey, 'the alerts of a')
    const next = (cluster: string, endedAt: number) => {
      const observer = new QueryObserver(before.qc, before.options)
      const stop = observer.subscribe(() => {})
      observer.setOptions(shown(cluster, endedAt).options)
      const { data } = observer.getCurrentResult()
      stop()
      return data
    }
    expect(next('a', END + DAY)).toBe('the alerts of a')
    expect(next('b', END)).toBeUndefined()
  })

  it('reads the timeline again when it moves, and not while it stays', () => {
    const at = (endedAt: number) => keys(() => { useAnnotations({ rollouts: true, events: 'all', namespace: '', queries: [] }, true, END - 3_600_000, END, NOW, 'c', '', false, endedAt) }, 'annotations')
    expect(at(END)).toEqual(at(END))
    expect(at(END)).not.toEqual(at(END + DAY))
  })
})
