import { describe, expect, it } from 'vitest'

import { TRACE_COLUMNS, shownColumn, sortShown, toggleColumn, type TraceColumn } from './traceSearch'

describe('the search table column picker (SZ-K9)', () => {
  it('hides and shows a column, the pick box and trace ID never', () => {
    const hidden = toggleColumn(new Set<TraceColumn>(), 'service')
    expect(shownColumn(hidden, 'service')).toBe(false)
    expect(shownColumn(hidden, 'name')).toBe(true)
    expect(shownColumn(hidden, 'traceId')).toBe(true)
    expect(shownColumn(hidden, 'pick')).toBe(true)
    expect(toggleColumn(hidden, 'service').size).toBe(0)
  })
  it('draws no sort by a hidden column, and the same sort again when it is shown', () => {
    const sort = { key: 'duration', desc: true } as const
    const hidden = toggleColumn(new Set<TraceColumn>(), 'duration')
    expect(sortShown(sort, hidden)).toBeNull()
    expect(sortShown(sort, toggleColumn(hidden, 'duration'))).toEqual(sort)
    expect(sortShown(sort, toggleColumn(new Set<TraceColumn>(), 'name'))).toEqual(sort)
    expect(sortShown(null, hidden)).toBeNull()
  })
  it('keeps the last shown column', () => {
    let hidden: ReadonlySet<TraceColumn> = new Set()
    for (const c of TRACE_COLUMNS) hidden = toggleColumn(hidden, c)
    expect(hidden.size).toBe(TRACE_COLUMNS.length - 1)
    expect(hidden.has('errors')).toBe(false)
  })
})
