import { describe, expect, it } from 'vitest'

import { diffQuery, type DiffPiece } from './diff'

const changed = (before: string, after: string): DiffPiece[] => {
  const d = diffQuery(before, after)
  if (d.kind !== 'changed') throw new Error(d.kind)
  return d.pieces
}
const of = (pieces: DiffPiece[], op: DiffPiece['op']) => pieces.filter((p) => p.op === op).map((p) => p.text.trim())
const side = (pieces: DiffPiece[], drop: DiffPiece['op']) => pieces.filter((p) => p.op !== drop).map((p) => p.text).join('')

describe('what changed between two queries', () => {
  it('shows an added condition', () => {
    const before = 'sum by (pod) (rate(x_total{namespace="shop"}[5m]))'
    const after = 'sum by (pod) (rate(x_total{namespace="shop",code="500"}[5m]))'
    const pieces = changed(before, after)
    expect(of(pieces, 'add')).toEqual([',code="500"'])
    expect(of(pieces, 'del')).toEqual([])
    expect(side(pieces, 'del')).toBe(after)
    expect(side(pieces, 'add')).toBe(before)
  })

  it('shows a swapped window and grouping', () => {
    const pieces = changed('sum by (pod) (rate(x_total[5m]))', 'sum by (node) (rate(x_total[1h]))')
    expect(of(pieces, 'del')).toEqual(['pod', '5m'])
    expect(of(pieces, 'add')).toEqual(['node', '1h'])
  })

  it('is the same query when only the spaces moved, but not the spaces of a string', () => {
    expect(diffQuery('sum(up)', ' sum( up ) ').kind).toBe('same')
    expect(diffQuery('{a="b c"}', '{a="b  c"}').kind).not.toBe('same')
  })

  it('calls it a new query past half of the words', () => {
    expect(diffQuery('up', 'sum by (pod) (rate(x_total[5m]))').kind).toBe('new')
    expect(diffQuery('', 'up').kind).toBe('new')
    expect(diffQuery('{a="b"} |= "x"', 'count_over_time({c="d"}[1h])').kind).toBe('new')
  })

  it('holds two queries of 4000 characters', () => {
    const long = `up{job=~"a"} + ${Array.from({ length: 400 }, (_, i) => `m${i}`).join(' + ')}`
    expect(of(changed(long, `${long} + extra`), 'add')).toEqual(['+ extra'])
  })
})
