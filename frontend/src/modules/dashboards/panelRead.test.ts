import { describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import type { Panel } from './model'
import type { Frame, PanelRequest } from './queries'
import type { PanelResult } from './panels/common'
import { tableViewOf } from './panels/table'
import { askedRequests, assembleRead, readTitle } from './panelRead'
import { INSPECT_TABS, inspectOf, nextInspectTab } from './inspect'
import { resultToDraw, transformResult } from './transforms'
import type { PanelRead } from './usePanelResult'

const frame = (refId: string, value: number, labels: Record<string, string> = {}): Frame => ({ refId, name: 'up', labels, times: [10, 20], values: [value, value] })
const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const read = (frames: Frame[]): PanelRead => ({ result: result(frames), loading: false, refreshing: false, unavailable: false })
const prom = (refId: string): PanelRequest => ({ kind: 'prometheus', refId, cluster: 'c', expr: 'up', instant: false, start: 1, end: 2, step: 15 }) as PanelRequest

describe('how a panel puts its extra requests together', () => {
  it('sends its own requests, then the comparison\'s, then the pinned values\'', () => {
    expect(askedRequests([prom('A')], [prom('A~cmp')], [prom('A~pin0')]).map((r) => r.refId)).toEqual(['A', 'A~cmp', 'A~pin0'])
  })

  it('moves a comparison\'s series forward by its span and names it; a read with none stays as it came', () => {
    const raw = read([frame('A', 1), frame('A~cmp', 2)])
    const out = assembleRead(raw, 1000, '1w before', null, 0)
    expect(out.result?.frames.map((f) => [f.refId, f.name, f.times[0]])).toEqual([['A', 'up', 10], ['A', 'up (1w before)', 11]])
    expect(assembleRead(raw, 0, '', null, 0)).toBe(raw)
  })

  it('names pinned series by their value', () => {
    const out = assembleRead(read([frame('A', 1), frame('A~pin1', 2)]), 0, '', { variable: 'pod', values: ['a', 'b'] }, 2)
    expect(out.result?.frames.map((f) => f.name)).toEqual(['up', 'up [b]'])
  })
})

describe('the panel title\'s hover text', () => {
  it('adds when the answer was last read, and only once there is an answer', () => {
    expect(readTitle('CPU', 5, 'last read 12:00:00')).toBe('CPU — last read 12:00:00')
    expect(readTitle('', 5, 'last read 12:00:00')).toBe('last read 12:00:00')
    expect(readTitle('CPU', undefined, '')).toBe('CPU')
  })
})

describe('what a panel draws from its transformations', () => {
  const kept = result([frame('A', 1)])
  const other = result([frame('A', 2)])
  it('the transformed answer for the answer just read, the kept one for a stale answer', () => {
    expect(resultToDraw(kept, kept, { result: other })).toBe(other)
    expect(resultToDraw(kept, null, { result: other })).toBe(kept)
    expect(resultToDraw(kept, kept, null)).toBe(kept)
  })

  it('a table panel draws the tables a transformation gave, else a row a series', () => {
    const panel = { kind: 'table', queries: [] } as unknown as Panel
    const base = result([frame('A', 1, { pod: 'a' }), frame('A', 2, { pod: 'b' })])
    expect(tableViewOf(panel, base).rows).toHaveLength(2)
    const out = transformResult(base, [{ id: 'limit', options: { limitField: 1 } }], 'table', [{ refId: 'A', ext: { format: 'table' } } as never]).result
    const view = tableViewOf(panel, out)
    expect(view.rows).toHaveLength(1)
    expect(view.columns.map((c) => c.label)).toEqual(['Time', 'pod', 'Value'])
  })
})

describe('the inspector', () => {
  it('counts the comparison\'s and the pinned requests among those sent', () => {
    const own = [prom('A')]
    const out = inspectOf(askedRequests(own, [prom('A~cmp')], []), result([frame('A', 1)]), 1, null)
    expect(out.stats.sent).toBe(2)
    expect(out.requests.map((r) => r.refId)).toEqual(['A', 'A~cmp'])
  })

  it('says how long each request took and which was slowest', () => {
    const answer = { ...result([frame('A', 1)]), took: { A: 40, 'A~cmp': 90 } }
    const out = inspectOf(askedRequests([prom('A')], [prom('A~cmp')], []), answer, 1, null)
    expect(out.requests.map((r) => r.tookMs)).toEqual([40, 90])
    expect(out.stats.slowestMs).toBe(90)
    expect(out.stats.totalMs).toBe(130)
    expect(inspectOf([prom('A')], result([]), 1, null).stats.slowestMs).toBeUndefined()
  })

  it('moves between its tabs with the arrow keys, Home and End', () => {
    expect(nextInspectTab('request', 'ArrowRight')).toBe('response')
    expect(nextInspectTab('request', 'ArrowLeft')).toBe('panel')
    expect(nextInspectTab('panel', 'ArrowRight')).toBe('request')
    expect(nextInspectTab('stats', 'Home')).toBe(INSPECT_TABS[0])
    expect(nextInspectTab('stats', 'End')).toBe('panel')
    expect(nextInspectTab('stats', 'a')).toBeNull()
  })
})
