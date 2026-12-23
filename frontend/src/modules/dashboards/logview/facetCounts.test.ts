import { describe, expect, it } from 'vitest'

import type { LogSearchLine } from '@/services/api/types'
import { facetsOf, type Pick } from './facets'

const line = (pod: string, namespace: string): LogSearchLine => ({ ts: '2026-12-11T10:00:00Z', line: 'x', namespace, pod, container: 'c' })
const lines = [line('a', 'n1'), line('a', 'n1'), line('b', 'n1'), line('c', 'n2'), line('d', 'n2'), line('d', 'n2')]
const levels = lines.map(() => 'other' as const)
const counts = (picks: Pick[], field: string) => facetsOf(lines, levels, picks).find((f) => f.field === field)?.values.map((v) => [v.value, v.count])

describe('facet counts under picks', () => {
  it('counts every line when nothing is picked', () => {
    expect(counts([], 'pod')).toEqual([['a', 2], ['d', 2], ['b', 1], ['c', 1]])
  })

  it('counts a field over the lines the other fields\' picks keep', () => {
    expect(counts([{ field: 'namespace', value: 'n1', mode: 'include' }], 'pod')).toEqual([['a', 2], ['b', 1]])
    expect(counts([{ field: 'pod', value: 'a', mode: 'exclude' }], 'namespace')).toEqual([['n2', 3], ['n1', 1]])
  })

  it('does not narrow a field by its own picks', () => {
    expect(counts([{ field: 'namespace', value: 'n1', mode: 'include' }], 'namespace')).toEqual([['n1', 3], ['n2', 3]])
  })
})
