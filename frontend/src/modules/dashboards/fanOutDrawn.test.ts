import { describe, expect, it } from 'vitest'

import { topSeriesOf } from './drilldown/model'
import { fanCells, narrowTo, seriesKey } from './fanOut'
import type { Frame } from './queries'
import type { PanelResult } from './panels/common'

// The fan-out makes its cells from the answer as the panel draws it, and each cell filters that same answer, by the
// series' own key and not its place: the answer read (a, b, c) and the answer drawn (b, c, after the top-series cut or a
// transformation) are different lists, and a cell must show its own series in both.

const frame = (name: string, mean: number, labels: Record<string, string> = {}): Frame => ({ refId: 'A', name, labels, times: [1, 2], values: [mean, mean] })
const read: PanelResult = { frames: [frame('a', 1), frame('b', 10), frame('c', 5)], moreSeries: 0, logs: [], logsTruncated: false }

describe('the fan-out over an answer that is not the one read', () => {
  const drawn = topSeriesOf(read, 2)

  it('the drawn answer is another list than the read one', () => {
    expect(read.frames.map((f) => f.name)).toEqual(['a', 'b', 'c'])
    expect(drawn.frames.map((f) => f.name)).toEqual(['b', 'c'])
  })

  it('each cell of the drawn answer filters its own series out of the drawn answer', () => {
    const { cells } = fanCells(drawn.frames, { by: 'series' })
    expect(cells.map((c) => c.title)).toEqual(['b', 'c'])
    for (const c of cells) expect(narrowTo(drawn, { by: 'series' }, c.key).frames.map((f) => f.name)).toEqual([c.title])
  })

  it('a cell made from the read answer finds nothing where its series was cut, and never another series', () => {
    const cutOut = fanCells(read.frames, { by: 'series' }).cells[0]
    expect(cutOut.title).toBe('a')
    expect(narrowTo(drawn, { by: 'series' }, cutOut.key).frames).toEqual([])
  })

  it('tells series of one name apart by their labels, and keeps one cell for the same series twice', () => {
    const frames = [frame('cpu', 1, { pod: 'x' }), frame('cpu', 2, { pod: 'y' }), frame('cpu', 3, { pod: 'x' })]
    expect(new Set(frames.map(seriesKey)).size).toBe(2)
    const out = fanCells(frames, { by: 'series' })
    expect(out.cells).toHaveLength(2)
    expect(narrowTo({ ...read, frames }, { by: 'series' }, out.cells[0].key).frames).toHaveLength(2)
  })
})
