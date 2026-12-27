import { describe, expect, it } from 'vitest'

import type { FactList } from './facts'
import { listsWith, lookFor, lookNotices, namesWith, wantedOf, type Wanted } from './lookFor'

const lists: FactList[] = [
  { of: 'metrics', ref: 'A', state: 'ok', cut: true },
  { of: 'labels', ref: 'B', state: 'ok', cut: true, names: ['app'], looked_for: ['old'] },
  { of: 'variable:pod', state: 'ok' },
  { of: 'metadata', state: 'failed', cut: true },
]

describe('the words the model wants more names for', () => {
  it('takes three at most, of a list read and cut, not looked for before', () => {
    const asked = [
      { list: 'variable:pod', word: 'web' }, { list: 'metadata', word: 'id' }, { list: 'labels', word: 'old' },
      { list: 'metrics', word: 'a b' }, { list: 'metrics', word: 'x{y' }, { list: 'nothing', word: 'x' }, null,
      { list: 'metrics', word: 'restart' }, { list: 'metrics', word: 'restart' }, { list: 'labels', word: '재시작' }, { list: 'labels', word: 'pod' }, { list: 'metrics', word: 'more' },
    ]
    expect(wantedOf(asked, lists).map((w) => `${w.list}:${w.word}`)).toEqual(['metrics:restart', 'labels:재시작', 'labels:pod'])
    expect(wantedOf(undefined, lists)).toEqual([])
  })

  it('reads the store for each word and gives the names not sent before', async () => {
    const reads: Wanted[] = []
    const looked = await lookFor([{ list: 'metrics', word: 'restart' }, { list: 'labels', word: 'pod' }], lists, async (w) => {
      reads.push(w)
      return w.list === 'metrics' ? { names: ['x_restarts_total', 'sent_restart'], truncated: true } : { names: ['app', 'pod_name'] }
    }, { metrics: ['sent_restart'] })
    expect(reads).toEqual([{ list: 'metrics', ref: 'A', word: 'restart' }, { list: 'labels', ref: 'B', word: 'pod' }])
    expect(looked.found).toEqual([
      { list: 'metrics', ref: 'A', names: ['x_restarts_total'], truncated: true },
      { list: 'labels', ref: 'B', names: ['pod_name'], truncated: false },
    ])
    expect(namesWith(['sent_restart', 'b'], looked, 'metrics', 2)).toEqual(['x_restarts_total', 'sent_restart'])
    const next = listsWith(lists, looked)
    expect(next[0]).toEqual({ ...lists[0], looked_for: ['restart'] })
    expect(next[1]).toEqual({ ...lists[1], names: ['pod_name', 'app'], looked_for: ['old', 'pod'] })
    expect(next[2]).toBe(lists[2])
    expect(wantedOf([{ list: 'metrics', word: 'restart' }], next)).toEqual([])
    expect(lookNotices(looked)).toEqual([{ id: 'names_found', args: { names: ['x_restarts_total', 'pod_name'] } }, { id: 'list_cut' }])
  })

  it('says none was found, and apart from that why a read failed', async () => {
    const none = await lookFor([{ list: 'metrics', word: 'zz' }], lists, async () => ({ names: [] }))
    expect(lookNotices(none)).toEqual([{ id: 'names_none', args: { words: ['zz'] } }])
    const failed = await lookFor([{ list: 'metrics', word: 'zz' }], lists, async () => { throw new Error('500') })
    expect(lookNotices(failed)).toEqual([{ id: 'names_unread', args: { reason: '500' } }])
    expect(lookNotices(await lookFor([], lists, async () => ({ names: [] })))).toEqual([])
  })
})
