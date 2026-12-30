import { describe, expect, it } from 'vitest'

// A table holds rows that are no points of a series (a join adds the rows of the others), and a column made across series
// has a value in them. A number read row by row goes through noPoints, pointCells or pointValues (transforms/types.ts);
// this counts the places that read a column's values themselves, in every file that handles tables, so a new one is seen.

const sources = import.meta.glob(['./**/*.ts', './**/*.tsx', '!./**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const handlesTables = (path: string, text: string): boolean => path.startsWith('./transforms/') || /transforms\/types'/.test(text)
const reads = (text: string): number => text.split('\n')
  .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
  .reduce((n, line) => n + (line.replace(/Object\.values/g, '').match(/\.values\b(?!\s*\()/g)?.length ?? 0), 0)

// Each count is of reads looked at: they pass the rule, or need not (keys, texts, places, rows kept as they are, values of
// frames, which tablesToFrames made by the rule). A new read of numbers passes the rule first; then the count changes.
const LOOKED_AT: Record<string, number> = {
  // an option of the panel (reduceOptions.values), no column
  'PanelFrame.tsx': 1,
  'edit/transforms/StepTables.tsx': 3,
  'inspect.ts': 6,
  'panels/TablePanel.tsx': 1,
  // two of the six are a query's own series colouring its line by its last value
  'panels/common.ts': 6,
  'panels/geomap/geomap.ts': 7,
  'panels/table.ts': 7,
  // two of the nine are the values of a query's series by time (the XY chart's join)
  'panels/xy.ts': 9,
  'transforms/combine.ts': 31,
  'transforms/configFromData.ts': 2,
  'transforms/geo.ts': 7,
  'transforms/heatmap.ts': 1,
  'transforms/joinLabels.ts': 1,
  'transforms/locate.ts': 7,
  'transforms/nested.ts': 6,
  'transforms/prepare.ts': 2,
  // two more in rowsToFields: a row's other cells, handed to the settings (lastNotNull, which skips an empty one) and to
  // labels (text)
  'transforms/shape.ts': 17,
  'transforms/smoothing.ts': 8,
  'transforms/trend.ts': 6,
  'transforms/types.ts': 23,
}

describe('reads of a table\'s columns', () => {
  it('are each one that was looked at', () => {
    const found = Object.fromEntries(Object.entries(sources)
      .filter(([path, text]) => handlesTables(path, text))
      .map(([path, text]) => [path.slice(2), reads(text)])
      .filter(([, n]) => (n as number) > 0))
    expect(found).toEqual(LOOKED_AT)
  })
})
