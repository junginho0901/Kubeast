import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { expandLink, linkTarget, rowLinks, type LinkAccess, type LinkRow } from './dataLinks'
import { linkRowOf, tableOf } from './table'
import { interpolate, interpolateAddress, interpolateLogQL, interpolateLogsQL, interpolatePromQL, interpolateText, type Scope } from '../variables'
import { linkAddressOk } from '../edit/draft'
import { formatUrlFilter, parseUrlFilters } from '../adhoc'
import { toScope, type ResolvedVariable } from '../variableState'
import type { Panel } from '../model'

const UUID = '0123abcd-0123-4abc-8abc-0123456789ab'
const row = (over: Partial<LinkRow> = {}): LinkRow => ({ valueText: '12.5 ms', valueRaw: '12.5', valueNumeric: '12.5', fieldName: 'Value', labels: { pod: 'web-1' }, seriesName: 'latency', ...over })
const open: LinkAccess = { modules: { known: true, names: ['dashboards'] }, has: () => true, grant: () => null }

describe('the names a link may use of a point and a row', () => {
  it('writes the time of the point in milliseconds, and nothing where there is none', () => {
    expect(expandLink('t=${__value.time}', row({ valueTime: '1700000000000' }))).toBe('t=1700000000000')
    expect(expandLink('t=${__value.time}', row())).toBe('t=')
  })

  it('writes the display name of the field', () => {
    expect(expandLink('${__field.displayName}', row({ displayName: 'A & B' }))).toBe('A%20%26%20B')
    expect(expandLink('${__field.displayName}', row())).toBe('Value')
  })

  it('writes another cell of the same row by place or by column name, for a table', () => {
    const r = row({ fields: [{ name: 'pod', text: 'web-1' }, { name: 'Node name', text: 'n 2' }] })
    expect(expandLink('${__data.fields[1]}|${__data.fields["Node name"]}|${__data.fields[0]}', r)).toBe('n%202|n%202|web-1')
    // a cell the row does not have, and any row that is not a table's, write nothing: the name never reaches the address
    expect(expandLink('${__data.fields[7]}${__data.fields["nope"]}', r)).toBe('')
    expect(expandLink('x=${__data.fields[0]}', row())).toBe('x=')
  })

  it('keeps every new value one part of the address', () => {
    const bad = 'a&b=1#c"d\ne'
    const r = row({ valueTime: bad, displayName: bad, fields: [{ name: 'x', text: bad }] })
    const text = expandLink('https://example.com/?a=${__value.time}&b=${__field.displayName}&c=${__data.fields[0]}&d=${__data.fields["x"]}', r)
    const url = new URL(text)
    expect([...url.searchParams.keys()]).toEqual(['a', 'b', 'c', 'd'])
    expect(url.hash).toBe('')
    for (const k of ['a', 'b', 'c', 'd']) expect(url.searchParams.get(k)).toBe(bad)
  })

  it('takes the cells of a table row by column', () => {
    const panel: Panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
    const frames = [{ refId: 'A', name: 'a', labels: { pod: 'web-1', zone: 'z&1' }, times: [1], values: [3] }]
    const { columns, rows } = tableOf(panel, frames)
    const r = linkRowOf(rows[0], columns)
    expect(r.fields?.map((f) => f.name)).toContain('zone')
    expect(expandLink('${__data.fields["zone"]}', r)).toBe('z%261')
  })
})

describe('the links of a console address that names the time range and the variables', () => {
  const scope: Scope = {
    fromMs: 1000, toMs: 2000, interval: '1m', intervalMs: 60000,
    variables: [
      { name: 'ns', kind: 'custom', multi: true, value: ['a b', 'c&d'], text: ['a b', 'c&d'], options: [] },
      { name: 'one', kind: 'custom', value: ['x'], text: ['x'], options: [] },
      { name: 'k', kind: 'constant', value: ['hidden'], text: ['hidden'], options: [] },
      { name: 'f', kind: 'adhoc', value: ['pod|=|web-1', 'a|!=|b#c'], text: [], options: [] },
    ],
  }

  it('writes the range as from and to in milliseconds', () => {
    expect(interpolate('/x?${__url_time_range}', scope, true).text).toBe('/x?from=1000&to=2000')
    expect(interpolateAddress('/x?${__url_time_range}', scope)).toBe('/x?from=1000&to=2000')
  })

  it('writes every variable as var-name=value, one per value, each value percent-encoded', () => {
    const text = interpolateAddress('/x?${__all_variables}', scope)
    expect(text).toBe('/x?var-ns=a%20b&var-ns=c%26d&var-one=x&var-f=pod%7C%3D%7Cweb-1&var-f=a%7C%21%3D%7Cb%23c')
    expect(interpolate('${__all_variables}', scope, true).text).toBe(text.slice('/x?'.length))
  })

  it('writes the range as it is set while it is relative, and in milliseconds while it is not', () => {
    const rel: Scope = { ...scope, range: { from: 'now-6h', to: 'now' } }
    expect(interpolateAddress('/x?${__url_time_range}', rel)).toBe('/x?from=now-6h&to=now')
    expect(interpolate('${__url_time_range}', { ...scope, range: { from: 'now/d', to: 'now' } }, true).text).toBe('from=now%2Fd&to=now')
    // an absolute or odd range text is never copied
    expect(interpolate('${__url_time_range}', { ...scope, range: { from: '2026-01-01', to: 'now&x=1' } }, true).text).toBe('from=1000&to=2000')
  })

  it('leaves both names in a query, a text panel and a query variable, as the Go package does', () => {
    const q = 'up{a="${__all_variables}"} ${__url_time_range}'
    expect(interpolatePromQL(q, scope).text).toContain('${__all_variables}')
    expect(interpolateLogQL(q, scope).text).toContain('${__url_time_range}')
    expect(interpolateLogsQL('_msg:x ${__all_variables}', scope).text).toContain('${__all_variables}')
    expect(interpolate(q, scope, false).text).toBe(q)
    expect(interpolate(q, scope).text).toBe(q)
    expect(interpolateText('${__all_variables}', scope).text).toContain('${__all_variables}')
  })

  it('shows a stored dashboard address that holds many variable values', () => {
    const many: Scope = { ...scope, variables: [{ name: 'pod', kind: 'custom', multi: true, value: Array.from({ length: 60 }, (_, i) => `web-${String(i).padStart(14, '0')}`), text: [], options: [] }] }
    const text = interpolateAddress('/dashboards/' + UUID + '?${__all_variables}', many)
    expect(text.length).toBeGreaterThan(1000)
    expect(linkTarget(text, 'c1')).not.toBeNull()
  })

  it('lets a stored dashboard address with them be shown', () => {
    const links = [{ title: 'go', url: `/dashboards/${UUID}?\${__url_time_range}&\${__all_variables}` }]
    const got = rowLinks(links, row(), (s) => interpolate(s, scope, true).text, 'c1', open, (s) => interpolateAddress(s, scope))
    expect(got).toHaveLength(1)
    expect(got[0].target.kind).toBe('console')
    expect(linkTarget(`/dashboards/${UUID}?from=1&to=2&var-a=%26`, 'c1')).not.toBeNull()
  })
})

describe('what a value can not do to the address through the new names', () => {
  const write = (s: string) => s
  const shown = (url: string, r: LinkRow) => rowLinks([{ title: 't', url }], r, write, 'c1', open)

  it('never lets a cell, a time or a name change the scheme, the host or the structure', () => {
    for (const bad of ['javascript:alert(1)', '//evil.example/x', 'https://evil.example', '/explore?cluster=c1&x=1', 'a/../../b', 'x\r\nHost: evil']) {
      const r = row({ fields: [{ name: 'c', text: bad }], valueTime: bad, displayName: bad })
      expect(shown('${__data.fields[0]}', r)).toHaveLength(0)
      expect(shown('${__value.time}:alert(1)', r)).toHaveLength(0)
      const got = shown('https://example.com/p?a=${__data.fields[0]}&b=${__value.time}&c=${__field.displayName}', r)
      expect(got).toHaveLength(1)
      const target = got[0].target
      if (target.kind !== 'external') throw new Error('expected an outside address')
      const url = new URL(target.href)
      expect(url.protocol).toBe('https:')
      expect(url.host).toBe('example.com')
      expect(url.pathname).toBe('/p')
      expect([...url.searchParams.keys()]).toEqual(['a', 'b', 'c'])
    }
  })

  it('does not let the editor take a link made only of a value, or a value in the scheme place', () => {
    for (const url of ['${__value.text}', '${__value.text}:alert(1)', 'javascript:${__value.text}', '${__data.fields[0]}']) expect(linkAddressOk(url)).toBe(false)
  })

  it('writes an ad hoc variable\'s own filters only, never its base ones, so a link to the same dashboard does not grow them', () => {
    const base = { key: 'job', operator: '=', value: 'api' }
    const given = [{ key: 'pod', operator: '=', value: 'a' }]
    let filters = [base, ...given]
    for (let click = 0; click < 3; click++) {
      const adhoc = { name: 'f', label: 'f', kind: 'adhoc', hide: 0, multi: false, includeAll: false, options: [], filters, given: filters.slice(1), value: filters.map(formatUrlFilter), text: [] } as ResolvedVariable
      const query = interpolateAddress('/x?${__all_variables}', { fromMs: 1000, toMs: 2000, interval: '1m', intervalMs: 60000, variables: toScope([adhoc]) })
      expect(query).toBe('/x?var-f=pod%7C%3D%7Ca')
      const sent = new URLSearchParams(query.slice(3)).getAll('var-f')
      filters = [base, ...parseUrlFilters(sent)]
      expect(filters).toEqual([base, ...given])
    }
  })

  it('writes the link names only where the caller asks: every call of the view page for a title passes true, a query passes none', () => {
    const page = readFileSync(new URL('../DashboardViewPage.tsx', import.meta.url), 'utf8')
    const calls = page.match(/\binterpolate\(/g) ?? []
    expect(calls).toHaveLength(5)
    expect(page.match(/\binterpolate\([^\n]*?, true\)\.text/g)).toHaveLength(5)
    for (const name of ['../queries.ts', '../variableState.ts']) {
      const src = readFileSync(new URL(name, import.meta.url), 'utf8')
      for (const c of src.match(/\binterpolate\([^\n]*?\)\.text|\binterpolate\(q\.expr \?\? '', scope(, false)?\)/g) ?? []) expect(c).toMatch(/, false\)/)
    }
  })
})
