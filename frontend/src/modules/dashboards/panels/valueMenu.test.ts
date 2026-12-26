import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import type { LinkAccess } from './dataLinks'
import { externalItem } from './externalItem'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import type { Table } from '../transforms/types'
import { tableOf, tableOfTables } from './table'
import { pickColumns } from './tableLayout'
import { askLabelsOf, askNamesOf, itemCount, keyClosesToTrigger, menuKeyTarget, openKeyStart, orderChips, pressIsOutside, soleItem, startItem, valueItemsOf } from './valueItems'

// What a value's menu lists and how the keys move in it: the items are worked out from the row alone, so they are
// tested as functions; the focus itself is measured in the browser (e2e dashboards-blend).

const ID = '0f9d8c7b-1a2b-4c3d-8e4f-5a6b7c8d9e0f'
const allowAll: LinkAccess = { modules: { known: true, names: ['dashboards'] }, has: () => true, grant: () => null }
const labels = { namespace: 'apps', pod: 'web-1', node: 'ip-10-0-0-1', service: 'web' }
const row = { valueText: '3', valueRaw: '3', valueNumeric: '3', fieldName: 'm', labels, seriesName: 'm' }
const args = { row, labels, write: (s: string) => s, cluster: 'kind-a', sameCluster: true, access: allowAll }

describe('the items of a value', () => {
  it('lists the console resources narrowest first: Pod, Service, Node, Namespace', () => {
    const { chips } = valueItemsOf(args)
    expect(chips.map((c) => c.kind)).toEqual(['Pod', 'Service', 'Node', 'Namespace'])
    expect(orderChips([...chips].reverse()).map((c) => c.kind)).toEqual(['Pod', 'Service', 'Node', 'Namespace'])
  })

  it('leaves out a chip the person may not open', () => {
    const noPods: LinkAccess = { ...allowAll, has: (perm) => perm !== 'resource.pod.read' }
    expect(valueItemsOf({ ...args, access: noPods }).chips.map((c) => c.kind)).toEqual(['Service', 'Node', 'Namespace'])
    const limited: LinkAccess = { ...allowAll, grant: () => ['other'] }
    expect(valueItemsOf({ ...args, access: limited }).chips).toEqual([])
  })

  it('gives no chip for a panel of another cluster', () => {
    expect(valueItemsOf({ ...args, sameCluster: false }).chips).toEqual([])
  })

  it('keeps the data links after the chips, written from the row', () => {
    const items = valueItemsOf({ ...args, links: [{ title: 'Pod ${__field.labels.pod}', url: `/dashboards/${ID}?var-pod=\${__field.labels.pod}`, newTab: false }] })
    expect(items.links).toHaveLength(1)
    expect(items.links[0].title).toBe('Pod web-1')
    expect(items.links[0].target).toEqual({ kind: 'console', path: `/dashboards/${ID}?var-pod=web-1`, cluster: 'kind-a' })
    expect(itemCount(items)).toBe(5)
  })

  it('opens a stat tile straight onto its only item and onto no item otherwise', () => {
    expect(soleItem(valueItemsOf({ ...args, labels: { namespace: 'apps' }, row: { ...row, labels: { namespace: 'apps' } } }))).toEqual({ chip: expect.objectContaining({ kind: 'Namespace', name: 'apps' }) })
    expect(soleItem(valueItemsOf(args))).toBeNull()
    expect(soleItem({ chips: [], links: [] })).toBeNull()
  })
})

describe('the keys of the menu button pattern', () => {
  it('opens on Enter, Space and ArrowDown at the first item and on ArrowUp at the last', () => {
    expect(openKeyStart('Enter')).toBe('first')
    expect(openKeyStart(' ')).toBe('first')
    expect(openKeyStart('ArrowDown')).toBe('first')
    expect(openKeyStart('ArrowUp')).toBe('last')
    expect(openKeyStart('a')).toBeNull()
  })

  it('moves with the arrows around the ends, and to the ends with Home and End', () => {
    expect(menuKeyTarget('ArrowDown', 3, 0)).toBe(1)
    expect(menuKeyTarget('ArrowDown', 3, 2)).toBe(0)
    expect(menuKeyTarget('ArrowUp', 3, 0)).toBe(2)
    expect(menuKeyTarget('ArrowUp', 3, -1)).toBe(2)
    expect(menuKeyTarget('Home', 3, 2)).toBe(0)
    expect(menuKeyTarget('End', 3, 0)).toBe(2)
    expect(menuKeyTarget('x', 3, 0)).toBeNull()
    expect(menuKeyTarget('ArrowDown', 0, -1)).toBeNull()
  })

  it('puts the focus on the first item when it opens, on the last for ArrowUp, and on none with no item', () => {
    expect(startItem('first', 3)).toBe(0)
    expect(startItem('last', 3)).toBe(2)
    expect(startItem('first', 0)).toBeNull()
    expect(startItem('last', 0)).toBeNull()
  })

  it('closes on Escape and Tab with the focus back on the trigger, and on no other key', () => {
    expect(keyClosesToTrigger('Escape')).toBe(true)
    expect(keyClosesToTrigger('Tab')).toBe(true)
    for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'a']) expect(keyClosesToTrigger(k)).toBe(false)
  })
})

describe('a press outside the menu', () => {
  const inside = { contains: (n: Node) => n === (menuNode as Node) }
  const menuNode = {} as Node
  const triggerNode = {} as Node
  const elsewhere = {} as Node
  const trigger = { contains: (n: Node) => n === triggerNode }

  it('is not one on the menu or on its trigger, so the trigger\'s own click closes it once and does not open it again', () => {
    expect(pressIsOutside(menuNode, inside, trigger)).toBe(false)
    expect(pressIsOutside(triggerNode, inside, trigger)).toBe(false)
    expect(pressIsOutside(elsewhere, inside, trigger)).toBe(true)
  })

  it('counts the trigger as outside only when the menu names none (a click on the plot opens the menu)', () => {
    expect(pressIsOutside(triggerNode, inside, null)).toBe(true)
    expect(pressIsOutside(triggerNode, null, undefined)).toBe(true)
  })
})

describe('a data link to another host in the menu', () => {
  const html = (url: string) => renderToStaticMarkup(createElement('div', null, externalItem(url, 'Runbook', 'k', 'table-row-link', () => {})))

  it('is a menu item the arrow keys, Tab and Escape reach, opening a new tab with no opener', () => {
    const out = html('https://wiki.example.com/run')
    expect(out).toContain('<a ')
    expect(out).toContain('role="menuitem"')
    expect(out).toContain('href="https://wiki.example.com/run"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('rel="noopener noreferrer"')
    expect(out).toContain('data-testid="table-row-link"')
    expect(out).toContain('(wiki.example.com)')
  })

  it('is words with no link and no menu item for an address that is not http or https', () => {
    const out = html('javascript:alert(1)')
    expect(out).not.toContain('<a ')
    expect(out).not.toContain('menuitem')
    expect(out).toContain('Runbook')
  })
})

describe('the labels a row asks the AI about', () => {
  it('sorts them, leaves out empty and __ names and cuts at 8 labels of 80 characters', () => {
    expect(askLabelsOf({ pod: 'web-1', __name__: 'm', namespace: 'apps', empty: '' })).toBe('namespace=apps, pod=web-1')
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${String(i).padStart(2, '0')}`, 'x'.repeat(100)]))
    const parts = askLabelsOf(many).split(', ')
    expect(parts).toHaveLength(8)
    expect(parts[0]).toBe(`k00=${'x'.repeat(80)}`)
  })

  const frame = (labels: Record<string, string>): Frame => ({ refId: 'A', name: 'A', labels, times: [0], values: [1] })
  const panel = { kind: 'table', options: {} } as unknown as Panel
  const asked = (rows: { labels?: Record<string, string> }[], names: Set<string>) => rows.map((r) => askLabelsOf(r.labels, names))

  it('D1: leaves out a field a transformation made from a value (a number turned to text)', () => {
    const tables: Table[] = [{ fields: [
      { name: 'pod', type: 'string', values: ['web-1'] },
      { name: 'Value', type: 'string', values: ['12345.678'] },
    ] }]
    const { columns, rows } = tableOfTables(tables, panel)
    expect(rows[0].labels).toEqual({ pod: 'web-1', Value: '12345.678' })
    const names = askNamesOf([frame({ pod: 'web-1' })], columns)
    expect(asked(rows, names)).toEqual(['pod=web-1'])
  })

  it('D2: leaves out a label column the table does not show', () => {
    const frames = [frame({ pod: 'web-1', session_id: 'abc123' })]
    const { columns, rows } = tableOf(panel, frames)
    const shown = pickColumns(columns, ['pod'])
    expect(columns.map((c) => c.label)).toContain('session_id')
    expect(asked(rows, askNamesOf(frames, shown))).toEqual(['pod=web-1'])
    expect(asked(rows, askNamesOf(frames, columns))).toEqual(['pod=web-1, session_id=abc123'])
  })

  it('T6: the question never holds a cell, a number or the row key', () => {
    const frames = [{ ...frame({ pod: 'web-1' }), values: [12345.678] }]
    const { columns, rows } = tableOf(panel, frames)
    expect(Object.values(rows[0].cells)).toContain('12346')
    const text = asked(rows, askNamesOf(frames, columns)).join(' ')
    for (const cell of Object.values(rows[0].cells)) if (cell !== 'web-1') expect(text).not.toContain(cell)
    expect(text).toBe('pod=web-1')
  })

  it('is empty for a row with no labels', () => {
    expect(askLabelsOf(undefined)).toBe('')
    expect(askLabelsOf({})).toBe('')
  })
})

describe('asking about a value kube-state-metrics measured', () => {
  it('sends the object\'s labels, not the exporter\'s', () => {
    const asked: string[] = []
    const items = valueItemsOf({
      row: {} as never, labels: { job: 'kube-state-metrics', instance: '10.0.1.5:8080', namespace: 'shop', deployment: 'web', pod: 'kps-kube-state-metrics-6d8f9c7b5-x2x4k', service: 'kps-kube-state-metrics', container: 'kube-state-metrics' }, write: (t) => t, cluster: 'c', sameCluster: false,
      access: { modules: { known: true, names: [] }, has: () => false, grant: () => null }, askAbout: (labels) => asked.push(labels),
    })
    items.ask?.()
    expect(asked[0]).toContain('deployment=web')
    expect(asked[0]).not.toMatch(/pod=|service=|container=/)
  })
})
