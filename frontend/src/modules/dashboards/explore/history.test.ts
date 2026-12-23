import { afterEach, describe, expect, it, vi } from 'vitest'

import { holdPerson } from '@/services/personStorage'
import { browserStorage, HISTORY_KEY, HISTORY_MAX, STARS_MAX, forScope, loadHistory, pressRun, recordRun, saveHistory, toggleStar, type HistoryEntry, type HistoryScope, type KeyValueStore } from './history'

const A: HistoryScope = { store: 'loki', cluster: 'c1', source: '' }
const B: HistoryScope = { store: 'loki', cluster: 'c2', source: '' }
const memory = (): KeyValueStore & { data: Record<string, string> } => {
  const data: Record<string, string> = {}
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v } }
}

describe('the history of Explore', () => {
  it('keeps a run per cluster, store and store name, a repeat moving up with its star', () => {
    let e: HistoryEntry[] = []
    e = recordRun(e, A, '{a="1"}', 1)
    e = recordRun(e, B, '{a="1"}', 2)
    e = toggleStar(e, A, '{a="1"}', 3)
    e = recordRun(e, A, '{a="1"}', 4)
    expect(e).toHaveLength(2)
    expect(forScope(e, A).starred.map((x) => x.at)).toEqual([4])
    expect(forScope(e, B).recent).toHaveLength(1)
    expect(forScope(e, { ...A, source: 'other' })).toEqual({ starred: [], recent: [] })
    expect(forScope(e, { ...A, store: 'victorialogs' })).toEqual({ starred: [], recent: [] })
  })

  it('keeps nothing empty or oversized and trims the others per scope while the stars stay', () => {
    expect(recordRun([], A, '   ', 1)).toEqual([])
    expect(recordRun([], A, 'x'.repeat(4001), 1)).toEqual([])
    let e: HistoryEntry[] = toggleStar([], A, 'starred', 0)
    for (let i = 1; i <= HISTORY_MAX + 5; i++) e = recordRun(e, A, `q${i}`, i)
    expect(forScope(e, A).recent).toHaveLength(HISTORY_MAX)
    expect(forScope(e, A).starred.map((x) => x.query)).toEqual(['starred'])
    let many: HistoryEntry[] = []
    for (let i = 0; i < STARS_MAX + 3; i++) many = toggleStar(many, A, `s${i}`, i)
    expect(many.filter((x) => x.starred)).toHaveLength(STARS_MAX)
  })

  it('reads a damaged or foreign list as empty and writes nothing without a store', () => {
    const s = memory()
    expect(loadHistory(s)).toEqual([])
    s.data[HISTORY_KEY] = '{not json'
    expect(loadHistory(s)).toEqual([])
    s.data[HISTORY_KEY] = JSON.stringify([{ store: 'x', cluster: 'c', source: '', query: 'q' }, { store: 'loki', cluster: 'c', source: '', query: 'ok', at: 1, starred: true }])
    expect(loadHistory(s).map((x) => x.query)).toEqual(['ok'])
    saveHistory(null, [])
    saveHistory(s, recordRun([], A, 'q', 1))
    expect(JSON.parse(s.data[HISTORY_KEY])).toHaveLength(1)
    expect(loadHistory(null)).toEqual([])
  })
})

describe('a press of the Run button', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('puts the query in the history of its store, cluster and source, and then runs it', () => {
    vi.stubGlobal('window', { localStorage: memory() })
    holdPerson('p1')
    const order: string[] = []
    pressRun({ scope: { cluster: 'c1', source: 'logs-a' } }, 'loki', '{app="web"}', () => order.push(`run after ${loadHistory(browserStorage()).length} saved`))
    expect(loadHistory(browserStorage()).map((e) => [e.store, e.cluster, e.source, e.query])).toEqual([['loki', 'c1', 'logs-a', '{app="web"}']])
    expect(order).toEqual(['run after 1 saved'])
  })

  it('only runs where the box has no scope to record under', () => {
    const store = memory()
    vi.stubGlobal('window', { localStorage: store })
    const run = vi.fn()
    pressRun({}, 'loki', 'x', run)
    expect(run).toHaveBeenCalledTimes(1)
    expect(store.data).toEqual({})
  })
})
