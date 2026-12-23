import { describe, expect, it } from 'vitest'

import { MAX_SPAN_MS, pickedRange, shifted, zoomedOut } from './zoom'
import { cell, csvName, csvOf } from './panels/csv'
import type { PanelResult } from './panels/common'

describe('the range picked on a graph', () => {
  it('is the dragged span in milliseconds, whichever way it was dragged', () => {
    expect(pickedRange(1000, 1600)).toEqual({ fromMs: 1_000_000, toMs: 1_600_000 })
    expect(pickedRange(1600, 1000)).toEqual({ fromMs: 1_000_000, toMs: 1_600_000 })
  })

  it('is none for a click or a span under a second', () => {
    expect(pickedRange(1000, 1000)).toBeNull()
    expect(pickedRange(1000, 1000.4)).toBeNull()
    expect(pickedRange(NaN, 5)).toBeNull()
  })
})

describe('zoom out and the steps back and forward', () => {
  it('doubles the range around its middle, at most a year', () => {
    expect(zoomedOut({ fromMs: 1000, toMs: 3000 })).toEqual({ fromMs: 0, toMs: 4000 })
    const wide = zoomedOut({ fromMs: 0, toMs: MAX_SPAN_MS })
    expect(wide.toMs - wide.fromMs).toBe(MAX_SPAN_MS)
  })

  it('moves the range by half its length and keeps its length', () => {
    expect(shifted({ fromMs: 0, toMs: 4000 }, 1)).toEqual({ fromMs: 2000, toMs: 6000 })
    expect(shifted({ fromMs: 0, toMs: 4000 }, -1)).toEqual({ fromMs: -2000, toMs: 2000 })
  })
})

describe('the panel menu\'s CSV', () => {
  const result: PanelResult = {
    frames: [
      { refId: 'A', name: 'cpu', labels: { pod: 'a' }, times: [60, 120], values: [1, 2.5] },
      { refId: 'B', name: '=SUM(x)', labels: {}, times: [120, 180], values: [7, null] },
    ],
    moreSeries: 0, logs: [], logsTruncated: false,
  }

  it('writes a time column and a column per series, the times of all series joined, a missing value empty', () => {
    expect(csvOf(result)).toBe(
      'time,"cpu{pod=""a""}",\'=SUM(x)\r\n'
      + '1970-01-01T00:01:00.000Z,1,\r\n'
      + '1970-01-01T00:02:00.000Z,2.5,7\r\n'
      + '1970-01-01T00:03:00.000Z,,\r\n',
    )
  })

  it('writes a logs panel\'s lines and nothing for an answer with none', () => {
    const logs: PanelResult = { frames: [], moreSeries: 0, logsTruncated: false, logs: [{ ts: '2026-12-09T00:00:00Z', namespace: 'web', pod: 'p', container: 'c', line: 'GET /a, "ok"' }] }
    expect(csvOf(logs)).toBe('time,namespace,pod,container,line\r\n2026-12-09T00:00:00Z,web,p,c,"GET /a, ""ok"""\r\n')
    expect(csvOf({ frames: [], moreSeries: 0, logs: [], logsTruncated: false })).toBeNull()
    expect(csvOf(null)).toBeNull()
  })

  it('defuses a formula start and quotes what holds a comma', () => {
    expect(cell('=1+1')).toBe("'=1+1")
    expect(cell('a,b')).toBe('"a,b"')
    expect(cell('a;b')).toBe('"a;b"')
    expect(cell(-3)).toBe('-3')
    expect(cell(NaN)).toBe('')
  })

  it('names the file from the title', () => {
    expect(csvName('CPU by pod / 5m')).toBe('cpu-by-pod-5m.csv')
    expect(csvName('---')).toBe('panel.csv')
  })
})
