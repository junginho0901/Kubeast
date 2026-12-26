import { describe, expect, it } from 'vitest'

import { CUSTOM_KEY } from '../edit/panel/optionTable'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import type { Table } from '../transforms/types'
import { labelChips } from './dataLinks'
import { cellChipOf, filterRows, footerOf, linkRowOf, ROW_SELECT_KEY, rowSelectOf, splitRowItems, statusClass, tableOf, tableOfTables, tableOptionsOf, type TableColumn } from './table'

const frame = (labels: Record<string, string>, v: number, refId = 'A'): Frame => ({ refId, name: 'x', labels, times: [1, 2], values: [0, v] })
const panel = (extra: Partial<Panel> = {}): Panel => ({
  kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
  fieldDefaults: { unit: 'percent', thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }] } }, ...extra,
})

describe('the table options', () => {
  it('takes Grafana\'s defaults when nothing is written', () => {
    expect(tableOptionsOf(panel())).toEqual({ showHeader: true, footer: { show: false, calc: 'sum' }, cell: 'auto', filterable: false, pageSize: 0 })
  })

  it('reads the options and the draw settings kept in ext', () => {
    const p = panel({ options: { showHeader: false, footer: { show: true, reducer: ['max'] }, pageSize: 5.9 }, ext: { [CUSTOM_KEY]: { cellOptions: { type: 'gauge' }, filterable: true } } })
    expect(tableOptionsOf(p)).toEqual({ showHeader: false, footer: { show: true, calc: 'max' }, cell: 'gauge', filterable: true, pageSize: 5 })
  })

  it('reads a cell type it does not draw as plain text', () => {
    expect(tableOptionsOf(panel({ ext: { [CUSTOM_KEY]: { cellOptions: { type: 'json-view' } } } })).cell).toBe('auto')
  })
})

describe('the table rows', () => {
  const frames = [frame({ pod: 'a' }, 90), frame({ pod: 'b' }, 40)]

  it('gives each value its threshold colour and its place between the field\'s min and max', () => {
    const { rows } = tableOf(panel(), frames)
    expect(rows[0].tokens['value:A']).toBe('state-crit')
    expect(rows[1].tokens['value:A']).toBe('state-ok')
    expect(rows[1].shares['value:A']).toBeCloseTo(0.4)
  })

  it('reduces each value column in a footer, in that column\'s unit', () => {
    const { columns, rows } = tableOf(panel(), frames)
    expect(footerOf(panel(), frames, columns, rows, 'sum').cells['value:A']).toBe('130%')
    expect(footerOf(panel(), frames, columns, rows, 'max').cells['value:A']).toBe('90%')
    expect(footerOf(panel(), frames, columns, rows, 'mean').cells['value:A']).toBe('65%')
  })

  it('reduces only the rows a filter left', () => {
    const { columns, rows } = tableOf(panel(), frames)
    const kept = filterRows(rows, { 'label:pod': 'B' })
    expect(kept).toHaveLength(1)
    expect(footerOf(panel(), frames, columns, kept, 'sum').cells['value:A']).toBe('40%')
    expect(filterRows(rows, { 'label:pod': '  ' })).toBe(rows)
  })
})

describe('status badges', () => {
  it('say the class of an HTTP status in letters and a state colour', () => {
    expect(statusClass('200')).toEqual({ text: '2xx', token: 'state-ok' })
    expect(statusClass('404')).toEqual({ text: '4xx', token: 'state-warn' })
    expect(statusClass('503')).toEqual({ text: '5xx', token: 'state-crit' })
    expect(statusClass('301')?.text).toBe('3xx')
  })

  it('leave any other value as it is', () => {
    expect(statusClass('2000')).toBeNull()
    expect(statusClass('ok')).toBeNull()
    expect(statusClass('600')).toBeNull()
  })
})

describe('a row that sets a variable and names its link values', () => {
  const { columns, rows } = tableOf(panel(), [frame({ __name__: 'up', pod: 'a', namespace: 'apps' }, 12.5)])
  const keyed = (column: unknown, variable: unknown) => panel({ ext: { [ROW_SELECT_KEY]: { column, variable } } })

  it('takes the column and the variable the panel names when both exist', () => {
    expect(rowSelectOf(keyed('pod', 'pick'), columns, ['pick'])).toEqual({ key: 'label:pod', variable: 'pick' })
    expect(rowSelectOf(keyed('pod', 'pick'), columns, ['other'])).toBeNull()
    expect(rowSelectOf(keyed('missing', 'pick'), columns, ['pick'])).toBeNull()
    expect(rowSelectOf(keyed('Value', 'pick'), columns, ['pick'])).toBeNull()
    expect(rowSelectOf(keyed(3, 'pick'), columns, ['pick'])).toBeNull()
    expect(rowSelectOf(panel(), columns, ['pick'])).toBeNull()
  })

  it('gives a link the first value column and the labels of the row', () => {
    expect(linkRowOf(rows[0], columns)).toMatchObject({ valueRaw: '12.5', fieldName: 'Value', seriesName: 'up', labels: { pod: 'a', namespace: 'apps' } })
  })
})

describe('the cells that are links and the row menu', () => {
  const { columns, rows } = tableOf(panel(), [frame({ pod: 'web-1', namespace: 'apps', node: 'ip-10-0-0-1' }, 3)])
  const chips = labelChips({ pod: 'web-1', namespace: 'apps', node: 'ip-10-0-0-1' }, true)
  const pod = columns.find((c) => c.label === 'pod') as TableColumn
  const items = { chips, links: [] }

  it('makes a label column named pod, namespace, node or service whose cell is the chip\'s name a link', () => {
    expect(cellChipOf(pod, rows[0], chips)?.kind).toBe('Pod')
    expect(cellChipOf(columns.find((c) => c.label === 'namespace') as TableColumn, rows[0], chips)?.kind).toBe('Namespace')
    expect(cellChipOf(columns.find((c) => c.label === 'node') as TableColumn, rows[0], chips)?.kind).toBe('Node')
  })

  it('leaves a number column, a column no chip is named by and a cell that is not the chip\'s name as text', () => {
    expect(cellChipOf(columns.find((c) => c.numeric) as TableColumn, rows[0], chips)).toBeNull()
    expect(cellChipOf({ key: 'label:other', label: 'other', numeric: false }, rows[0], chips)).toBeNull()
    expect(cellChipOf(pod, { ...rows[0], cells: { ...rows[0].cells, [pod.key]: 'other' } }, chips)).toBeNull()
  })

  it('leaves the chips no cell is to the row menu, and the column that sets a variable keeps its click', () => {
    expect(splitRowItems(columns, rows[0], items).rest.chips).toEqual([])
    const noNode = splitRowItems(columns.filter((c) => c.label !== 'node'), rows[0], items)
    expect(noNode.rest.chips.map((c) => c.kind)).toEqual(['Node'])
    const picked = splitRowItems(columns, rows[0], items, pod.key)
    expect(Object.keys(picked.cells)).not.toContain(pod.key)
    expect(picked.rest.chips.map((c) => c.kind)).toEqual(['Pod'])
  })
})

describe('a table a transformation gave (the restarts-by-pod shape)', () => {
  const tables: Table[] = [{
    refId: 'A',
    fields: [
      { name: 'pod', type: 'string', values: ['a', 'b', 'c'] },
      { name: 'Value', displayName: 'Restarts', type: 'number', refId: 'A', values: [90, 40, 10] },
    ],
  }]
  const p = panel({ options: { footer: { show: true, reducer: ['sum'] } }, ext: { [CUSTOM_KEY]: { cellOptions: { type: 'color-background' } } } })

  it('keeps a threshold colour and a place on the bar for each number cell', () => {
    const { rows } = tableOfTables(tables, p)
    expect(rows[0].tokens['field:Restarts']).toBe('state-crit')
    expect(rows[1].tokens['field:Restarts']).toBe('state-ok')
    expect(rows[1].shares['field:Restarts']).toBeCloseTo(0.4)
  })

  it('reduces the number column in the footer, in the column\'s unit', () => {
    const { columns, rows } = tableOfTables(tables, p)
    expect(footerOf(p, [], columns, rows, 'sum').cells['field:Restarts']).toBe('140%')
  })

  it('pages by a default size when the panel switches paging on without a size', () => {
    expect(tableOptionsOf(panel({ options: { footer: { enablePagination: true } } })).pageSize).toBe(10)
    expect(tableOptionsOf(panel({ options: { footer: { enablePagination: true }, pageSize: 3 } })).pageSize).toBe(3)
    expect(tableOptionsOf(panel({ options: { pagination: true } })).pageSize).toBe(0)
  })
})

describe('the chips of a series kube-state-metrics measured', () => {
  // a Deployment's series keeps the pod, service and container of kube-state-metrics' scrape (honorLabels)
  const KSM_ROW = { job: 'kube-state-metrics', instance: '10.0.1.5:8080', namespace: 'shop', deployment: 'web', pod: 'kps-kube-state-metrics-6d8f9c7b5-x2x4k', service: 'kps-kube-state-metrics', container: 'kube-state-metrics' }

  it('name the namespace, not the exporter\'s Pod and Service', () => {
    expect(labelChips(KSM_ROW, true).map((c) => `${c.kind}/${c.name}`)).toEqual(['Namespace/shop'])
  })

  it('keep the Pod a series is about', () => {
    expect(labelChips({ ...KSM_ROW, uid: '6f1c' }, true).map((c) => c.kind)).toEqual(['Pod', 'Service', 'Namespace'])
  })
  it('keep a Pod whose series only has the collector\'s container, uid dropped', () => {
    const chips = labelChips({ job: 'kube-state-metrics', instance: '10.0.1.5:8080', namespace: 'shop', pod: 'cart-7d9f8b6c5-xk2lp', node: 'n1', container: 'kube-state-metrics' }, true)
    expect(chips.map((c) => c.kind)).toContain('Pod')
  })
})
