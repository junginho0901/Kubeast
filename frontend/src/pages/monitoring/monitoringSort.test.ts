import { describe, expect, it } from 'vitest'
import { cpuToMillis, memoryToBytes } from '@/utils/resourceQuantity'
import { ariaSortOf, compareText, nextSort, percentOf, sortForChat, sortRows, type SortState } from './monitoringSort'

interface Row { name: string; cpu: string; pct: string }
const value = (r: Row, key: 'name' | 'cpu' | 'pct') => (key === 'name' ? r.name : key === 'cpu' ? cpuToMillis(r.cpu) : percentOf(r.pct))
const run = (rows: Row[], sort: SortState<'name' | 'cpu' | 'pct'> | null) => sortRows(rows, sort, value, (r) => r.name).map((r) => r.name)

const rows: Row[] = [
  { name: 'c', cpu: '900m', pct: '12%' },
  { name: 'a', cpu: '1', pct: '-' },
  { name: 'b', cpu: '-', pct: '40%' },
  { name: 'd', cpu: '900m', pct: '12%' },
]

describe('Monitoring table sort', () => {
  it('compares the number, so 1 core is above 900m', () => {
    expect(run(rows, { key: 'cpu', dir: 'desc' })).toEqual(['a', 'c', 'd', 'b'])
    expect(run(rows, { key: 'cpu', dir: 'asc' })).toEqual(['c', 'd', 'a', 'b'])
  })

  it('puts a "-" last whichever way the column is turned', () => {
    expect(run(rows, { key: 'pct', dir: 'desc' }).at(-1)).toBe('a')
    expect(run(rows, { key: 'pct', dir: 'asc' }).at(-1)).toBe('a')
    expect(run(rows, { key: 'cpu', dir: 'asc' }).at(-1)).toBe('b')
  })

  it('orders the same values by name in both directions, so a refresh does not move them', () => {
    expect(run(rows, { key: 'cpu', dir: 'desc' }).slice(1, 3)).toEqual(['c', 'd'])
    expect(run(rows, { key: 'cpu', dir: 'asc' }).slice(0, 2)).toEqual(['c', 'd'])
  })

  it('leaves the rows as they came with no sort, and does not change the list it was given', () => {
    const before = rows.map((r) => r.name)
    expect(run(rows, null)).toEqual(before)
    run(rows, { key: 'name', dir: 'desc' })
    expect(rows.map((r) => r.name)).toEqual(before)
  })

  it('reads memory in bytes, not by its text', () => {
    const mem = [{ name: 'x', m: '900Mi' }, { name: 'y', m: '2Gi' }, { name: 'z', m: '-' }]
    expect(sortRows(mem, { key: 'm', dir: 'desc' }, (r) => memoryToBytes(r.m), (r) => r.name).map((r) => r.name)).toEqual(['y', 'x', 'z'])
  })

  it('goes biggest first on a first press of a usage column, A to Z on a name, then the other way, then back', () => {
    expect(nextSort(null, 'cpu')).toEqual({ key: 'cpu', dir: 'desc' })
    expect(nextSort({ key: 'cpu', dir: 'desc' }, 'cpu')).toEqual({ key: 'cpu', dir: 'asc' })
    expect(nextSort({ key: 'cpu', dir: 'asc' }, 'cpu')).toBeNull()
    expect(nextSort(null, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(nextSort({ key: 'cpu', dir: 'asc' }, 'memory')).toEqual({ key: 'memory', dir: 'desc' })
    expect(nextSort(null, 'memoryLimit')).toEqual({ key: 'memoryLimit', dir: 'desc' })
  })

  it('says the order to a screen reader and the floating chat', () => {
    expect(ariaSortOf({ key: 'cpu', dir: 'desc' }, 'cpu')).toBe('descending')
    expect(ariaSortOf({ key: 'cpu', dir: 'desc' }, 'name')).toBeUndefined()
    expect(sortForChat({ key: 'cpu', dir: 'desc' })).toEqual({ by: 'cpu', direction: 'desc' })
    expect(sortForChat(null)).toBeNull()
  })
})

describe('the compare of names', () => {
  it('orders numbers inside names as numbers, as localeCompare with numeric did', () => {
    expect(['web-10', 'web-9', 'web-1', 'api'].sort(compareText)).toEqual(['api', 'web-1', 'web-9', 'web-10'])
  })

  // 5 000 names took 208 ms with localeCompare and its options (a new comparer on each call), 10 ms with one collator.
  it('sorts 20 000 rows by name well inside a refresh', () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => ({ name: `pod-${(i * 7919) % 20_000}`, v: null as number | null }))
    const t0 = performance.now()
    const out = sortRows(rows, { key: 'cpu', dir: 'desc' }, (r) => r.v, (r) => r.name)
    expect(performance.now() - t0).toBeLessThan(400)
    expect(out[0].name).toBe('pod-0')
  })
})
