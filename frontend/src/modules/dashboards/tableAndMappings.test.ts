import { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'

import type { Panel, Variable } from './model'
import { panelLinksOf } from './linkLooks'
import { AnnoRows } from './panels/AnnoListPanel'
import { columnStyle, tableLayoutOf } from './panels/tableLayout'
import { displayNameOf, fieldFor, rangeOf } from './panels/common'
import { expandLink, linkTarget, rowLinks, seriesLinkRow, unfilledLinks, withView } from './panels/dataLinks'
import { dashSections, noteListOptions } from './panels/listKinds'
import { noteRows, withNotes } from './panels/annoList'
import { clickSort, columnFooterOf, fieldStyleOf, savedSortsOf, tableOptionsOf, type TableColumn } from './panels/table'
import { runTransforms } from './transforms'
import { interpolatePromQL } from './variables'
import { dropStale, movedByConsole, resolveVariables, toScope } from './variableState'
import type { Table } from './transforms/types'

const columns: TableColumn[] = [{ key: 'label:pod', label: 'pod', numeric: false }, { key: 'value:A', label: 'Value', numeric: true, config: { title: 'Used' } }]

describe('a table from a Grafana file', () => {
  const panel: Panel = { kind: 'table', options: { sortBy: [{ displayName: 'gone' }, { displayName: 'Used', desc: true }], enablePagination: true } }

  it('opens in the saved order, by the header as shown, and returns to it at the third press', () => {
    const saved = savedSortsOf(panel, columns)
    expect(saved).toEqual([{ key: 'value:A', desc: true }])
    const turned = clickSort(null, saved, 'value:A', true, false)
    expect(turned).toEqual([{ key: 'value:A', desc: false }])
    expect(clickSort(turned, saved, 'value:A', true, false)).toBeNull()
    // saved the other way round: the press still changes something
    expect(clickSort(null, [{ key: 'value:A', desc: false }], 'value:A', true, false)).toEqual([{ key: 'value:A', desc: true }])
    expect(clickSort(null, [], 'label:pod', false, false)).toEqual([{ key: 'label:pod', desc: false }])
  })

  it('pages with enablePagination, and a panel without the key does not', () => {
    expect([tableOptionsOf(panel).pageSize, tableOptionsOf({ kind: 'table' }).pageSize]).toEqual([10, 0])
  })

  it('takes a column\'s own footer calculations over the panel\'s', () => {
    const p: Panel = { kind: 'table', ext: { 'fieldConfig.defaults.custom': { footer: { reducers: ['sum'] } } } }
    const out = columnFooterOf(p, [columns[0], { ...columns[1], config: { reducers: ['max'] } }])
    expect([out.calcs, out.of.get('value:A')]).toEqual([['sum', 'max'], ['max']])
    expect(columnFooterOf({ kind: 'table' }, columns).calcs).toEqual([])
  })

  it('reads three CSS words of a style cell and nothing else', () => {
    expect(fieldStyleOf('{"color":"red","background-color":"green","font-weight":"bold","position":"fixed"}')).toEqual({ color: 'state-crit', background: 'state-ok', bold: true })
    for (const text of [undefined, 'red', '[1]', 'null']) expect(fieldStyleOf(text)).toEqual({})
  })
})

describe('the links of a panel', () => {
  it('offers no address that is not http, https or the console\'s', () => {
    const links = panelLinksOf({ kind: 'stat', ext: { links: [{ title: 'bad', url: 'javascript:alert(1)' }, { url: 'data:text/html,x' }, { title: 'ok', url: 'https://example.com/a', targetBlank: true }, { title: 'no url' }] } })
    expect(links.map((l) => l.url)).toEqual(['javascript:alert(1)', 'data:text/html,x', 'https://example.com/a'])
    expect(links.map((l) => linkTarget(l.url, 'c1')?.kind ?? null)).toEqual([null, null, 'external'])
  })
})

describe('lists', () => {
  it('has the one dashboard list until a section switch is written', () => {
    expect(dashSections({ kind: 'dashlist' })).toBeNull()
    expect(dashSections({ kind: 'dashlist', options: { showSearch: true } })).toEqual({ starred: false, recent: false, search: true })
  })

  it('lists notes that have every tag, only with showNotes', () => {
    expect(noteListOptions({ kind: 'annolist' })).toBeNull()
    const show = noteListOptions({ kind: 'annolist', options: { showNotes: true, tags: ['a'] } })!
    const note = (id: string, tags: string[]) => ({ id, tags, time: '2026-01-01T00:00:00Z', text: id, author_user_id: 'u', created_at: '2026-01-01T00:00:00Z' })
    const rows = noteRows([note('1', ['a', 'b']), note('2', ['b'])], { limit: 10, onlyInTimeRange: false, type: '', showRollouts: true }, show, 0, 1, (a) => `by ${a}`)
    expect(rows.map((r) => [r.title, r.about])).toEqual([['1', 'a, b · by u']])
    expect(withNotes(rows, rows, 1)).toHaveLength(1)
  })
})

describe('what an import keeps for every panel', () => {
  it('runs a range from the series\' own values with fieldMinMax', () => {
    const frame = { refId: 'A', name: 'a', labels: {}, times: [], values: [20, 40] }
    expect(rangeOf(fieldFor({ kind: 'stat' }, frame, 0), frame.values)).toEqual({ min: 0, max: 40 })
    expect(rangeOf(fieldFor({ kind: 'stat', ext: { 'fieldConfig.defaults.fieldMinMax': true } }, frame, 0), frame.values)).toEqual({ min: 20, max: 40 })
  })

  it('makes a field of each row of a wide table, with its settings and labels', () => {
    const wide: Table = { fields: [{ name: 'k', type: 'string', values: ['a', 'b'] }, { name: 'v', type: 'number', values: [5, 6] }, { name: 'max', type: 'number', values: [10, 20] }, { name: 'team', type: 'string', values: ['x', 'y'] }] }
    const out = runTransforms([wide], [{ id: 'rowsToFields', options: { mappings: [{ fieldName: 'team', handlerKey: 'field.label' }] } }])
    expect(out.tables[0].fields.map((f) => [f.name, f.config?.max, f.labels])).toEqual([['a', 10, { team: 'x' }], ['b', 20, { team: 'y' }]])
  })
})

// Grafana's allowCustomValue (a v2 file writes it true on its own) changes what the viewer may type, not the queries
describe('a variable imported with allowCustomValue', () => {
  const ctx = (selections: Record<string, string[]> = {}) => ({ fromMs: 0, toMs: 3_600_000, clusters: [], scopeCluster: '*', selectedCluster: '', selections })
  const variable = (values: string[], current: string, typed: boolean): Variable => ({
    name: 'pod', kind: 'custom', options: values.map((v) => ({ text: v, value: v })), current: { text: current, value: current }, ...(typed ? { ext: { allowCustomValue: true } } : {}),
  })
  const read = async (v: Variable, selections?: Record<string, string[]>) => {
    const out = await resolveVariables([v], ctx(selections), async () => [])
    const scope = { variables: toScope(out, true), fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }
    return { value: out[0].value, inString: interpolatePromQL('up{pod=~"$pod"}', scope), outside: interpolatePromQL('rate(x[$pod])', scope) }
  }

  it('asks what it asked before for the saved value and the listed ones, a .* choice too', async () => {
    for (const [values, current] of [[['.*', 'a.b'], '.*'], [['a.b', 'c'], 'a.b'], [['a', 'b'], 'gone']] as [string[], string][]) {
      expect(await read(variable(values, current, true))).toEqual(await read(variable(values, current, false)))
    }
    expect((await read(variable(['a', 'b'], 'gone', true))).value).toEqual(['a'])
    expect((await read(variable(['.*', 'a.b'], '.*', true))).inString.text).toBe('up{pod=~".*"}')
  })

  it('takes a typed value of the address and writes it as text', async () => {
    const got = await read(variable(['a', 'b'], 'a', true), { pod: ['x.y"'] })
    expect(got.value).toEqual(['x.y"'])
    expect(got.inString.text).toBe('up{pod=~"x\\\\.y\\""}')
    expect(got.outside.refused).toBe('pod')
  })
})

describe('what a fixed table and an empty list show', () => {
  it('leaves a column with a least width alone as saved, in a fixed table too', () => {
    const layout = tableLayoutOf({ kind: 'table', ext: { 'fieldConfig.defaults.custom': { minWidth: 150 } } })
    expect(columnStyle(layout, undefined, undefined, true)).toEqual({ minWidth: 150 })
    expect(columnStyle(layout, undefined, undefined, false)).toEqual({ minWidth: 150 })
  })

  it('says the notes were not read, or were cut, over a list with no row', () => {
    const html = renderToStaticMarkup(createElement(AnnoRows, { rows: [], notes: { showTime: true, unread: true, more: true } }))
    expect(html).toContain('data-testid="annolist-notes-unread"')
    expect(html).toContain('data-testid="annolist-notes-more"')
  })
})

describe('the labels of a series with no label name', () => {
  const labels = { Sensor: '3', Loc: 'PBI' }

  it('are written by name in a display name and in a link', () => {
    const frame = { name: 'n', labels } as unknown as Parameters<typeof displayNameOf>[1]
    expect(displayNameOf('${__field.labels}', frame)).toBe('Loc="PBI", Sensor="3"')
    expect(displayNameOf('${__field.labels.__values}', frame)).toBe('PBI, 3')
    const row = seriesLinkRow('n', { ...labels, 'a.b': 'x' }, '1', 1)
    expect(expandLink('${__field.labels.__values}|${__field.labels["a.b"]}', row)).toBe(`${encodeURIComponent('PBI, 3, x')}|x`)
    expect(expandLink('${__field.labels}', seriesLinkRow('n', labels, '1', 1))).toBe(encodeURIComponent('Loc="PBI", Sensor="3"'))
  })

  it('leave an address with a name nothing filled as text', () => {
    const links = [{ title: 'go', url: 'https://example.com/?v=${__values}', oneClick: true }]
    const row = seriesLinkRow('n', labels, '1', 1)
    const access = { modules: { known: true, names: [] }, has: () => false, grant: () => null }
    expect(linkTarget('https://example.com/?v=${__values}', 'c')).toBeNull()
    expect(withView(links[0].url, { keepTime: true }, { range: { from: 'now-1h', to: 'now' }, params: new URLSearchParams() })).toBe(links[0].url)
    expect(rowLinks(links, row, (t) => t, 'c', access)).toEqual([])
    expect(unfilledLinks(links, row, (t) => t)).toEqual([{ title: 'go', name: '${__values}' }])
  })
})

// namespace then pod: what a change of namespace left in the address is not a value the viewer typed
describe('a query variable below one that was changed', () => {
  const namespace: Variable = { name: 'namespace', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'namespace' }, ext: { allowCustomValue: true } }
  const pod: Variable = { name: 'pod', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'pod', expr: 'kube_pod_info{namespace="$namespace"}' }, ext: { allowCustomValue: true } }
  const fetch = async (req: { label?: string; expr?: string }) => (req.label === 'namespace' ? ['shop', 'pay'] : req.expr?.includes('"pay"') ? ['pay-1', 'both'] : ['web-1', 'both'])
  const read = async (selections: Record<string, string[]>, left?: Record<string, string[]>) =>
    (await resolveVariables([namespace, pod], { fromMs: 0, toMs: 3_600_000, clusters: [], scopeCluster: 'c1', selectedCluster: 'c1', selections, left }, fetch))[1]

  it('goes to the first value of the new list and takes the old one out of the address', async () => {
    const got = await read({ namespace: ['pay'], pod: ['web-1'] }, { pod: ['web-1'] })
    expect(got).toMatchObject({ value: ['pay-1'], stale: ['web-1'] })
    expect(got.allowCustom).toBeUndefined()
    const p = new URLSearchParams('var-namespace=pay&var-pod=web-1')
    dropStale(p, [got])
    expect(p.toString()).toBe('var-namespace=pay')
    expect((await read({ namespace: ['pay'] })).value).toEqual(['pay-1'])
  })

  it('marks them left when the console changes cluster and nothing else holds the dashboard to one', () => {
    const held: Variable = { name: 'cluster', kind: 'cluster' }
    const clusters = [{ id: 'c1' }, { id: 'c2' }]
    expect(movedByConsole([namespace, pod], {}, clusters, '*')).toEqual(['namespace', 'pod'])
    expect(movedByConsole([held, namespace], {}, clusters, '*')).toEqual(['namespace'])
    expect(movedByConsole([held, namespace], { cluster: ['c2'] }, clusters, '*')).toEqual([])
    expect(movedByConsole([{ ...held, current: { text: 'c2', value: 'c2' } }, namespace], {}, clusters, '*')).toEqual([])
    expect(movedByConsole([namespace], {}, clusters, 'c1')).toEqual([])
    expect(movedByConsole([{ ...namespace, ext: {} }], {}, clusters, '*')).toEqual([])
  })

  it('keeps a value the new list holds too, and one the viewer typed', async () => {
    const both = await read({ namespace: ['pay'], pod: ['both'] }, { pod: ['both'] })
    expect(both.value).toEqual(['both'])
    expect(both.stale).toBeUndefined()
    const typed = await read({ namespace: ['pay'], pod: ['web-9'] })
    expect(typed).toMatchObject({ value: ['web-9'], allowCustom: true })
    expect(typed.stale).toBeUndefined()
  })
})

describe('the links of a table row', () => {
  const access = { modules: { known: true, names: [] as string[] }, has: () => false, grant: () => null }
  const fields = Object.entries({ Namespace: 'kube system', Pod: 'a&b=1#', Type: 't', Workload: 'w', Cluster: 'c', namespace: 'ns', pod: 'p', 'a.b c': 'd', url: 'javascript:alert(1)', path: '/evil.example' })
    .map(([name, text]) => ({ name, text }))
  const row = { ...seriesLinkRow('n', { node: 'n1' }, '1', 1), fields }

  it('writes a column named with a dot or in brackets, escaped', () => {
    expect(expandLink('${__data.fields.Namespace}|${__data.fields.Pod}|${__data.fields["a.b c"]}', row)).toBe('kube%20system|a%26b%3D1%23|d')
  })

  it('still refuses an address a value would make dangerous', () => {
    expect(rowLinks([{ url: '${__data.fields.url}' }, { url: '/${__data.fields.path}' }], row, (t) => t, 'c1', access)).toEqual([])
    expect(linkTarget(expandLink('https://example.com/?n=${__data.fields.url}', row), 'c1')).toEqual({ kind: 'external', href: 'https://example.com/?n=javascript%3Aalert(1)' })
  })

  it('follows an address that keeps a name not of what was pressed, as 0.9.2 did', () => {
    for (const url of ['https://example.com/?${__url_tab_state}', 'https://example.com/?u=${__user.login}&f=${__from:date}']) expect(linkTarget(url, 'c1')?.kind).toBe('external')
  })

  it('opens every link of the published dashboards, as 0.9.2 did', () => {
    const corpus = resolve(process.cwd(), '../services/dashboards-service-go/internal/importer/grafana/testdata/corpus')
    const urls: string[] = []
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object') return
      const o = node as Record<string, unknown>
      if (typeof o.url === 'string' && o.url !== '' && 'title' in o) urls.push(o.url)
      Object.values(o).forEach(walk)
    }
    for (const name of readdirSync(corpus, { recursive: true }) as string[]) if (name.endsWith('.json')) walk(JSON.parse(readFileSync(join(corpus, name), 'utf8')))
    expect(urls).toHaveLength(50)
    // the dashboard's own variables are written by the screen: any word stands for one here
    const write = (t: string) => t.replace(/\$\{(?!__)[^}]*\}|\$(?!__)[A-Za-z]\w*/g, 'x')
    const closed = urls.filter((u) => linkTarget(write(expandLink(u, row)), 'c1') === null)
    expect(closed).toEqual([])
    expect(expandLink(urls.find((u) => u.includes('${__data.fields.Namespace}'))!, row)).toContain('kube%20system')
  })
})
