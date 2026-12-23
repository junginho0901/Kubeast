import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { annotationConfigOf } from './annotations'
import { linkAddressOk } from './edit/draft'
import type { Frame } from './queries'
import type { Panel, Spec } from './model'
import { DRAWN_CUSTOM_KEYS, DRAWN_OVERRIDE_KEYS, fieldFor } from './panels/common'
import { initialSort } from './panels/legendSort'
import { hiddenFrom, stackPlanOf } from './panels/seriesDraw'
import { columnConfigOf, tableOptionsOf, type TableColumn } from './panels/table'
import { customOf, legendOf, thresholdsShownOf, tooltipOf, zonesOf } from './panels/timeseries'
import { expandRepeats } from './structure'
import { queryOptionExtras } from './variableState'

// The document the AI builder's prompt teaches (ai-service tests/fixtures/dashboard_builder_draw_keys.json, which the dashboards
// service's /validate accepts and ai-service's tests hold to the prompt's words) is read here by the screens' own functions: a
// key the prompt teaches has to come out as the setting it names, not only be a key the schema lets through.

const FIXTURES = resolve(process.cwd(), '../services/ai-service/tests/fixtures')
const read = <T,>(name: string): T => JSON.parse(readFileSync(resolve(FIXTURES, name), 'utf8')) as T

const doc = read<{ spec: Spec }>('dashboard_builder_draw_keys.json')
const panels = doc.spec.panels as Record<string, Panel>
const frame = (name: string, refId: string): Frame => ({ refId, name, labels: {}, times: [], values: [] })

describe('the keys the builder prompt teaches are read by the screens', () => {
  it('draws the same keys the prompt tests are held to', () => {
    const drawn = read<{ override: string[]; custom: string[] }>('dashboard_drawn_keys.json')
    expect(drawn.override).toEqual([...DRAWN_OVERRIDE_KEYS])
    expect(drawn.custom).toEqual([...DRAWN_CUSTOM_KEYS])
  })

  it('reads the legend, the sort, the tooltip, the time zone and the panel-wide settings', () => {
    const p = panels.requests
    expect(legendOf(p)).toEqual({ show: true, table: true, right: true, calcs: ['last', 'max'] })
    const sort = initialSort((p.options as { legend: { sortBy: unknown; sortDesc: unknown } }).legend, ['last', 'max'])
    expect(sort?.desc).toBe(true)
    expect(tooltipOf(p)).toMatchObject({ mode: 'multi', sort: 'desc', hideZeros: true, maxWidth: 400, maxHeight: 300, showTotal: true, showPercent: true })
    expect(zonesOf(p, undefined).main).toBe('utc')
    const custom = customOf(p)
    expect(custom).toMatchObject({ drawStyle: 'line', lineWidth: 2, stacking: { mode: 'normal', group: 'A' }, axisWidth: 60, axisBorderShow: true, barWidthFactor: 0.6 })
    expect(thresholdsShownOf(custom)).toBe('line')
    for (const key of Object.keys(custom)) expect(DRAWN_CUSTOM_KEYS, key).toContain(key)
  })

  it('applies a series override: leaves it off the stack, hides it from the legend or the drawing and moves its axis', () => {
    const p = panels.requests
    const frames = [frame('api', 'A'), frame('limit', 'B'), frame('canary-1', 'A')]
    const fields = frames.map((f, i) => fieldFor(p, f, i))
    expect(stackPlanOf(fields, customOf(p).stacking).map((s) => s.mode)).toEqual(['normal', 'none', 'normal'])
    expect([...hiddenFrom(fields, 'legend')]).toEqual([1])
    expect([...hiddenFrom(fields, 'viz')]).toEqual([2])
    expect([...hiddenFrom(fields, 'tooltip')]).toEqual([2])
    expect(fields[1].over?.axisPlacement).toBe('right')
    expect(fields[0].unit).toBe('reqps')
    for (const o of p.overrides ?? []) for (const key of Object.keys(o.set)) expect(DRAWN_OVERRIDE_KEYS, key).toContain(key)
  })

  it('reads the table options and the column overrides', () => {
    const p = panels.pods
    expect(tableOptionsOf(p)).toMatchObject({ showHeader: true, footer: { show: true, calc: 'sum' }, filterable: true, pageSize: 20 })
    const column = (label: string): TableColumn => ({ key: label, label, numeric: true })
    expect(columnConfigOf(p, column('Value'), [])).toMatchObject({ title: 'Restarts', width: 120, align: 'right', style: { kind: 'color-background' } })
    expect(columnConfigOf(p, column('Time'), [])).toMatchObject({ hidden: true })
  })

  it('reads the annotation settings the way the prompt gives them', () => {
    expect(annotationConfigOf(doc.spec)).toMatchObject({ rollouts: true, events: 'warning', namespace: 'shop' })
    expect(annotationConfigOf(doc.spec)?.queries).toHaveLength(1)
  })

  it('draws every link of the document and holds the cases the builder check is held to', () => {
    const urls = [...(doc.spec.links ?? []).filter((l) => l.type !== 'dashboards'), ...Object.values(panels).flatMap((p) => p.fieldDefaults?.links ?? [])].map((l) => l.url)
    expect(urls.length).toBeGreaterThan(2)
    for (const url of urls) expect(linkAddressOk(url), url).toBe(true)
    for (const c of read<Array<{ url: string; ok: boolean }>>('dashboard_link_cases.json')) expect(linkAddressOk(c.url), c.url).toBe(c.ok)
  })

  it('reads the tag link and the fixed choices of a variable the way the prompt writes them', () => {
    const tagLink = (doc.spec.links ?? []).find((l) => l.type === 'dashboards')
    expect(tagLink).toMatchObject({ tags: ['kubernetes'], asDropdown: true, newTab: true, keepTime: true, includeVars: true })
    expect(tagLink?.url ?? '').toBe('')
    const variable = (doc.spec.variables ?? [])[0] as { ext?: Record<string, unknown> }
    expect(queryOptionExtras(variable.ext)).toEqual({ staticOptions: [{ text: 'None', value: 'none' }], staticOptionsOrder: 'before' })
  })

  it('lays the panels out with no two cells over one another, repeats included', () => {
    const items = doc.spec.layout.items ?? []
    const { cells } = expandRepeats(items, panels, () => ['a', 'b', 'c'])
    expect(cells.filter((c) => c.panel === 'memory').map((c) => [c.x, c.y, c.w])).toEqual([[0, 8, 8], [8, 8, 8], [16, 8, 8]])
    for (const a of cells) for (const b of cells) {
      if (a === b) continue
      expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.key} over ${b.key}`).toBe(false)
    }
  })
})
