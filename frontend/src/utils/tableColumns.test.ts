import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyHidden, getHidden, hiddenPositions, listColumns, parseHidden, setHidden, type ColumnInfo } from './tableColumns'

// A header cell and a table as far as tableColumns reads them (the suite runs without a DOM).
interface FakeCell {
  attrs: Record<string, string>
  text: string
  hasInput?: boolean
  colSpan?: number
}
const cell = (text: string, attrs: Record<string, string> = {}, extra: Partial<FakeCell> = {}): FakeCell => ({ attrs, text, ...extra })
const head = (...cells: FakeCell[]) => cells.map((c) => ({
  getAttribute: (n: string) => c.attrs[n] ?? null,
  hasAttribute: (n: string) => n in c.attrs,
  textContent: c.text,
  colSpan: c.colSpan ?? 1,
  querySelector: () => (c.hasInput ? {} : null),
}))
function fakeTable(cells: FakeCell[]) {
  const box = {
    attrs: {} as Record<string, string>,
    getAttribute(n: string) { return this.attrs[n] ?? null },
    setAttribute(n: string, v: string) { this.attrs[n] = v },
    removeAttribute(n: string) { delete this.attrs[n] },
  }
  const table = { tHead: { rows: [{ cells: head(...cells) }] }, parentElement: box }
  return { table: table as unknown as HTMLTableElement, box }
}

describe('what is kept', () => {
  it('reads a broken stored value as nothing hidden', () => {
    expect(parseHidden('{not json')).toEqual([])
    expect(parseHidden('{"a":1}')).toEqual([])
    expect(parseHidden('["age", 3]')).toEqual([])
    expect(parseHidden(JSON.stringify(Array.from({ length: 41 }, (_, i) => `k${i}`)))).toEqual([])
    expect(parseHidden('"age"')).toEqual([])
    expect(parseHidden(null)).toEqual([])
  })

  it('reads 40 keys, once each', () => {
    expect(parseHidden(JSON.stringify(Array.from({ length: 40 }, (_, i) => `k${i}`)))).toHaveLength(40)
    expect(parseHidden('["age","age","node"]')).toEqual(['age', 'node'])
  })

  describe('in a storage', () => {
    const store = new Map<string, string>()
    afterEach(() => { vi.unstubAllGlobals(); store.clear() })

    it('keeps a table apart from another and gives the same array while nothing changed', () => {
      vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
      setHidden('workloads/pods', ['age', 'node'])
      expect(getHidden('workloads/pods')).toEqual(['age', 'node'])
      expect(getHidden('workloads/pods')).toBe(getHidden('workloads/pods'))
      expect(getHidden('workloads/jobs')).toEqual([])
      store.set('kubeast.listColumns.workloads/jobs', '[[[')
      expect(getHidden('workloads/jobs')).toEqual([])
      setHidden('workloads/pods', [])
      expect(store.has('kubeast.listColumns.workloads/pods')).toBe(false)
    })

    it('keeps the choice in memory for the page when the storage is blocked', () => {
      const blocked = () => { throw new Error('blocked') }
      vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
      setHidden('blocked/table', ['age'])
      expect(getHidden('blocked/table')).toEqual(['age'])
    })
  })
})

describe('the columns of a table', () => {
  it('lists the cells with a key in order, the checkbox and the empty ones left out', () => {
    const { table } = fakeTable([
      cell('', {}, { hasInput: true }),
      cell('Namespace', { 'data-col': 'namespace' }),
      cell('Name', { 'data-col': 'name' }),
      cell('Age', { 'data-col': 'age' }),
      cell(''),
    ])
    const columns = listColumns(table)
    expect(columns.map((c) => [c.key, c.position, c.locked])).toEqual([
      ['namespace', 2, null],
      ['name', 3, 'name'],
      ['age', 4, null],
    ])
  })

  it('gives a header without a key one by its place, and keeps the first column as the name where none is called name', () => {
    const { table } = fakeTable([cell('Check'), cell('Severity'), cell('Findings')])
    expect(listColumns(table).map((c) => [c.key, c.locked])).toEqual([['col:1', 'name'], ['col:2', null], ['col:3', null]])
  })

  it('does not offer the column the list is sorted by', () => {
    const { table } = fakeTable([cell('Name', { 'data-col': 'name' }), cell('Age', { 'data-col': 'age', 'aria-sort': 'ascending' })])
    expect(listColumns(table).find((c) => c.key === 'age')?.locked).toBe('sorted')
    expect(listColumns(fakeTable([cell('Name', { 'data-col': 'name' }), cell('Age', { 'data-col': 'age', 'aria-sort': 'none' })]).table)[1].locked).toBeNull()
  })

  it('stops at a header that spans columns and at the 24th place', () => {
    expect(listColumns(fakeTable([cell('Name', { 'data-col': 'name' }), cell('Metrics', { 'data-col': 'm' }, { colSpan: 2 }), cell('Age', { 'data-col': 'age' })]).table).map((c) => c.key)).toEqual(['name'])
    const many = Array.from({ length: 30 }, (_, i) => cell(`C${i}`, { 'data-col': `c${i}` }))
    expect(listColumns(fakeTable(many).table)).toHaveLength(24)
  })

  it('has nothing for a table with no head', () => {
    expect(listColumns(null)).toEqual([])
    expect(listColumns({ tHead: null } as unknown as HTMLTableElement)).toEqual([])
  })
})

describe('the places to hide', () => {
  const columns: ColumnInfo[] = [
    { key: 'name', label: 'Name', position: 2, locked: 'name' },
    { key: 'age', label: 'Age', position: 3, locked: null },
    { key: 'node', label: 'Node', position: 5, locked: null },
    { key: 'status', label: 'Status', position: 6, locked: 'sorted' },
  ]
  it('counts from 1 by the header, and leaves a key the table has not, the name and the sorted column alone', () => {
    expect(hiddenPositions(columns, ['age', 'node', 'gone', 'name', 'status'])).toEqual([3, 5])
    expect(hiddenPositions(columns, [])).toEqual([])
  })

  it('writes them on the scroll box only when they change, and takes them off', () => {
    const { table, box } = fakeTable([cell('Name', { 'data-col': 'name' }), cell('Age', { 'data-col': 'age' }), cell('Node', { 'data-col': 'node' })])
    expect(applyHidden(table, ['age', 'node']).map((c) => c.key)).toEqual(['age', 'node'])
    expect(box.attrs['data-hide']).toBe('2 3')
    applyHidden(table, ['age'])
    expect(box.attrs['data-hide']).toBe('2')
    applyHidden(table, ['name', 'unknown'])
    expect('data-hide' in box.attrs).toBe(false)
  })
})
