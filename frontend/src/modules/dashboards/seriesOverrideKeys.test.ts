import { describe, expect, it } from 'vitest'

import { displayValue } from './format'
import { withGaps } from './gaps'
import type { Panel } from './model'
import { fieldFor } from './panels/common'
import { csvOfTable } from './panels/csv'
import { columnFieldOf, footerOf, tableOf, tableViewOf } from './panels/table'
import { axisGroupsOf, lineDashOf, thresholdLead } from './panels/timeseries'
import { runsOf } from './panels/trendLook'
import type { Frame } from './queries'

const frame = (name: string, times: number[], values: number[]): Frame => ({ refId: 'A', name, labels: {}, times, values, step: 60 }) as Frame

describe('override keys and series settings an import brings', () => {
  const mappings = [{ type: 'value', options: { '9': { text: 'nine' } } }]
  const panel: Panel = {
    kind: 'timeseries',
    fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ value: null, color: 'state-ok' }, { value: 5, color: 'state-crit' }] } },
    overrides: [{ matcher: { kind: 'byName', value: 'b' }, set: { mappings, color: { mode: 'thresholds' }, 'custom.thresholdsStyle': { mode: 'line' }, 'custom.axisLabel': 'words', 'custom.axisSoftMax': 50 } }],
  }
  const fields = [fieldFor(panel, frame('a', [0], [1]), 0), fieldFor(panel, frame('b', [0], [9]), 1)]

  it('gives the series its mappings, the colour of its last value and the axis words', () => {
    expect([fields[1].mappings, fields[1].token, fields[0].token === 'state-crit']).toEqual([mappings, 'state-crit', false])
    expect(axisGroupsOf(fields, {})[0].custom).toMatchObject({ axisLabel: 'words', axisSoftMax: 50 })
    expect(thresholdLead(fields, {})).toEqual({ at: 1, shown: 'line' })
  })

  it('draws the written dash and breaks a line at a hole longer than the limit', () => {
    expect(lineDashOf({ lineStyle: { fill: 'dash', dash: [3, 7] } })).toEqual([3, 7])
    expect(withGaps([frame('a', [0, 60, 120], [1, 2, 3])], [30])[0].values).toEqual([1, null, 2, null, 3])
    expect(runsOf([{ x: 0, y: 1 }, { x: 60, y: 2 }], false, true, 30_000)).toHaveLength(2)
  })
})

describe('a table whose override gives one series words', () => {
  const panel: Panel = { kind: 'table', overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { mappings: [{ type: 'value', options: { '0': { text: 'none yet' }, '1': { text: 'ready' } } }] } }] }
  const frames = [frame('a', [0], [0]), frame('b', [0], [1])]
  const { columns, rows } = tableOf(panel, frames)

  it('writes them in that series cell and not for the column', () => {
    expect(rows.map((r) => r.cells['value:A'])).toEqual(['none yet', '1'])
    expect(footerOf(panel, frames, columns, rows, 'max').cells['value:A']).toBe('1')
    const csv = csvOfTable(columns, rows, (c) => {
      const field = columnFieldOf(panel, c, frames)
      return { plain: (n) => displayValue(n, field).text }
    })
    expect(csv.split('\r\n').slice(1, 3)).toEqual(['none yet', 1].map(String))
  })
})

describe('a transformed table whose override names one value beside the panel\'s words', () => {
  const words = (value: string, text: string) => ({ type: 'value', options: { [value]: { text } } })
  const cases = [
    { name: 'a value only the panel names', panel: words('0', 'Down'), value: 0, cell: 'Down', csv: '0' },
    { name: 'a missing value only the panel names', panel: { type: 'special', options: { match: 'null', result: { text: 'No data' } } }, value: null, cell: 'No data', csv: 'No data' },
  ]

  for (const c of cases) {
    it(`keeps the panel's words for ${c.name}, in the cell and the CSV`, () => {
      const panel: Panel = { kind: 'table', fieldDefaults: { mappings: [c.panel] }, overrides: [{ matcher: { kind: 'byName', value: 'v' }, set: { mappings: [words('1', 'Ready')] } }] }
      const tables = [{ refId: 'A', fields: [{ name: 'v', type: 'number' as const, values: [c.value] }] }]
      const { columns, rows } = tableViewOf(panel, { frames: [], tables })
      expect(rows[0].cells['field:v']).toBe(c.cell)
      const csv = csvOfTable(columns, rows, (column) => {
        const field = columnFieldOf(panel, column, [])
        return { plain: (n) => displayValue(n, field).text }
      })
      expect(csv.split('\r\n')[1]).toBe(c.csv)
    })
  }
})
