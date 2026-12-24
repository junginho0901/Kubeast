import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import { applyPanelForm, panelForm } from '../draft'
import type { Frame, PanelRequest, RequestResult } from '../../queries'
import { answerSpan, inspectOf } from '../../inspect'
import { autoInstant, cardStatus, cardStatuses, followKind, formatStep, oneLine, resultRows } from './readModes'

const range: PanelRequest = { kind: 'prometheus', refId: 'A', cluster: 'c', expr: 'up', instant: false, start: 100, end: 400, step: 15, interval: '15s' }
const instant: PanelRequest = { kind: 'prometheus', refId: 'B', cluster: 'c', expr: 'up', instant: true, start: 400, end: 400, step: 15, interval: '15s' }
const frame = (refId: string, times: number[], values: (number | null)[], name = 'up'): Frame => ({ refId, name, labels: {}, times, values })
const answer = (frames: Frame[], tookMs = 42): RequestResult => ({ frames, moreSeries: 0, tookMs })

describe('query card status', () => {
  it('says series, time taken and the step that was sent', () => {
    const s = cardStatus(range, { isFetching: false, isError: false, data: answer([frame('A', [1, 2], [1, 1]), frame('A', [1, 2], [1, 1])]) })
    expect(s).toEqual({ refId: 'A', reading: false, series: 2, tookMs: 42, stepSec: 15 })
  })
  it('an instant read has no step', () => {
    const s = cardStatus(instant, { isFetching: false, isError: false, data: answer([frame('B', [400], [1])]) })
    expect(s?.stepSec).toBeUndefined()
    expect(s?.instant).toBe(true)
  })
  it('keeps one line of a failure, cut', () => {
    const s = cardStatus(range, { isFetching: false, isError: true, error: new Error(`first line\nsecond line`) })
    expect(s?.error).toBe('first line')
    expect(oneLine(new Error('x'.repeat(400))).length).toBe(160)
  })
  it('a read on its way is reading; a request not sent has no state', () => {
    expect(cardStatus(range, { isFetching: true, isError: false })?.reading).toBe(true)
    expect(cardStatus({ kind: 'skipped', refId: 'C', reason: 'empty' } as PanelRequest, undefined)).toBeNull()
    expect(Object.keys(cardStatuses([range, instant], [undefined, undefined]))).toEqual(['A', 'B'])
  })
  it('formats a step as it is written', () => {
    expect([formatStep(15), formatStep(90), formatStep(300), formatStep(3600), formatStep(86400)]).toEqual(['15s', '90s', '5m', '1h', '1d'])
  })
})

describe('Auto read is saved', () => {
  const panel: Panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up', instant: true, readAs: 'auto' }] }
  it('stays in the written panel and is read back by the form', () => {
    const form = panelForm(panel)
    expect(form.queries[0].readAs).toBe('auto')
    const next = applyPanelForm(panel, { ...form, title: 't' })
    expect(next.queries?.[0].readAs).toBe('auto')
  })
  it('is left out when another read is chosen', () => {
    const form = panelForm(panel)
    const next = applyPanelForm(panel, { ...form, queries: [{ ...form.queries[0], readAs: undefined, instant: false }] })
    expect(next.queries?.[0]).toEqual({ refId: 'A', store: 'prometheus', expr: 'up' })
  })
})

describe('an Auto card follows the panel kind', () => {
  const qs = [{ refId: 'A', readAs: 'auto' as const }, { refId: 'B', instant: true }]
  it('turns instant on for a table and off again for a time series, and leaves the other cards', () => {
    const toTable = followKind(qs, 'table')
    expect(toTable[0].instant).toBe(true)
    expect(toTable[1]).toBe(qs[1])
    expect(followKind(toTable, 'timeseries')[0].instant).toBe(false)
  })
  it('gives back the same array when nothing differs', () => {
    expect(followKind(qs, 'timeseries')).toBe(qs)
  })
})

describe('Auto read', () => {
  it('is instant for a table and a gauge only', () => {
    expect(['table', 'gauge', 'timeseries', 'stat'].map(autoInstant)).toEqual([true, true, false, false])
  })
})

describe('result rows', () => {
  it('lists the points series after series and says when it cut', () => {
    const r = resultRows([frame('A', [1, 2, 3], [1, null, 3]), frame('B', [1, 2], [4, 5], 'b')], 4)
    expect(r.rows).toHaveLength(4)
    expect(r.total).toBe(5)
    expect(r.rows[1]).toEqual({ refId: 'A', name: 'up', time: 2, value: null })
  })
})

describe('the answer a read gave', () => {
  it('names its first and last time and the commonest gap', () => {
    expect(answerSpan([frame('A', [100, 115, 130, 160], [1, 1, 1, 1])])).toEqual({ from: 100, to: 160, stepSec: 15 })
    expect(answerSpan([frame('A', [], [])])).toBeNull()
  })
  it('is in the inspector row of the request it answers', () => {
    const i = inspectOf([range, instant], { frames: [frame('A', [100, 115, 130], [1, 1, 1])], moreSeries: 0, logs: [], logsTruncated: false }, 1, null)
    expect(i.requests[0].answer).toEqual({ from: 100, to: 130, stepSec: 15 })
    expect(i.requests[1].answer).toBeUndefined()
  })
})
