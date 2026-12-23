import { describe, expect, it } from 'vitest'
import { searchCsv, searchCsvFile, searchCsvName } from './searchCsv'
import tableSrc from './SearchResultTable.tsx?raw'
import type { SearchResult } from './searchEngine'

const res = (over: Partial<SearchResult> & { raw?: Record<string, unknown> } = {}): SearchResult => ({
  kind: 'Pod', name: 'api-1', namespace: 'shop', status: 'Running', age: '3d',
  raw: { apiVersion: 'v1', metadata: { creationTimestamp: '2026-12-01T10:00:00Z', labels: { b: '2', a: '1' } } },
  ...over,
})

describe('Advanced Search CSV', () => {
  it('writes the header and one row a result with the object’s own time and its labels in key order', () => {
    // the semicolon between labels is a spreadsheet's separator in some regions, so that cell is quoted
    expect(searchCsv([res()])).toBe('kind,apiVersion,namespace,name,status,created,labels\r\nPod,v1,shop,api-1,Running,2026-12-01T10:00:00Z,"a=1;b=2"\r\n')
  })

  it('writes every result it is given, not a page of them', () => {
    const many = Array.from({ length: 1200 }, (_, i) => res({ name: `p${i}` }))
    expect(searchCsv(many).split('\r\n').length).toBe(1200 + 2)
  })

  it('defuses a name or a label that starts as a formula', () => {
    const out = searchCsv([res({ name: '=cmd|calc', raw: { apiVersion: '+1', metadata: { labels: { k: '@x' } } } })])
    expect(out).toContain(",'=cmd|calc,")
    expect(out).toContain(",'+1,")
    expect(out).toContain('k=@x')
    for (const row of out.split('\r\n').slice(1, -1)) expect(row).not.toMatch(/(^|,)[=+\-@]/)
  })

  it('quotes a comma, a quote and a line break, and keeps a cluster-scoped object’s namespace empty', () => {
    const out = searchCsv([res({ name: 'a,"b"\nc', namespace: '-' })])
    expect(out).toContain('"a,""b""\nc"')
    expect(out).toContain('Pod,v1,,"a,')
  })

  it('writes no body of the object: a Secret’s values and a YAML field are in no cell', () => {
    const secret = res({ kind: 'Secret', name: 'db', raw: { apiVersion: 'v1', data: { password: 'czNjcjN0' }, stringData: { token: 'hunter2' }, metadata: { creationTimestamp: 't', annotations: { note: 'kept-out' }, labels: { app: 'db' } } } })
    const out = searchCsv([secret])
    for (const leak of ['czNjcjN0', 'hunter2', 'kept-out', 'password', 'token']) expect(out).not.toContain(leak)
    expect(out.split('\r\n')[0]).toBe('kind,apiVersion,namespace,name,status,created,labels')
  })

  it('names the file, and ends it in -partial when a type was cut', () => {
    expect(searchCsvName(false)).toBe('advanced-search.csv')
    expect(searchCsvName(true)).toBe('advanced-search-partial.csv')
  })

  it('leaves what is not text empty', () => {
    expect(searchCsv([res({ status: undefined, raw: { apiVersion: 5, metadata: { creationTimestamp: 7, labels: { x: 1 } } } })])).toContain('Pod,,shop,api-1,,,x=')
  })

  it('the file the button writes: every result, and -partial when a type was cut or its read failed', () => {
    const rows = [res({ name: 'a' }), res({ name: 'b' })]
    expect(searchCsvFile(rows, [], [])).toEqual({ text: searchCsv(rows), name: 'advanced-search.csv' })
    expect(searchCsvFile(rows, [{ type: 'pods' }], []).name).toBe('advanced-search-partial.csv')
    expect(searchCsvFile(rows, [], ['secrets']).name).toBe('advanced-search-partial.csv')
  })

  // the button itself is drawn by the table: no DOM renderer in this suite, so only that it asks for this file
  it('is drawn by the table, which hands the file to saveCsv', () => {
    expect(tableSrc).toContain('searchCsvFile(sorted, cut, failed)')
    expect(tableSrc).toContain("data-testid=\"search-csv\"")
  })
})
