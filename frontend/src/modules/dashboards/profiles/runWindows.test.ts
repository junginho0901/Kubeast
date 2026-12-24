import { describe, expect, it } from 'vitest'

import { runWindows } from './runWindows'

const HOUR = 3_600_000
const base = { range: { from: 'now-1h', to: 'now' }, tz: '', compare: false, bFrom: '', bTo: '' }

describe('runWindows', () => {
  it('reads a relative range from the clock of each press', () => {
    const t0 = Date.UTC(2026, 0, 1, 10, 0, 0)
    const first = runWindows(base, t0)
    const later = runWindows(base, t0 + 30 * 60_000)
    expect(first.a).toEqual({ fromMs: t0 - HOUR, toMs: t0 })
    expect(later.a).toEqual({ fromMs: t0 - HOUR + 30 * 60_000, toMs: t0 + 30 * 60_000 })
  })

  it('keeps an absolute range where it is', () => {
    const range = { from: '2026-01-01T00:00:00Z', to: '2026-01-01T01:00:00Z' }
    expect(runWindows({ ...base, range }, 1).a).toEqual(runWindows({ ...base, range }, 9_999_999_999_999).a)
  })

  it('has no window for a range that is none, and no second one without a comparison', () => {
    expect(runWindows({ ...base, range: { from: 'now', to: 'now-1h' } }, 1_000_000).a).toBeNull()
    expect(runWindows({ ...base, bFrom: 'now-2h', bTo: 'now-1h' }, 1_000_000).b).toBeNull()
  })

  it('reads the second range of a comparison at the same moment as the first', () => {
    const t0 = Date.UTC(2026, 0, 1, 10, 0, 0)
    const w = runWindows({ ...base, compare: true, bFrom: 'now-2h', bTo: 'now-1h' }, t0)
    expect(w.b).toEqual({ fromMs: t0 - 2 * HOUR, toMs: t0 - HOUR })
    expect(runWindows({ ...base, compare: true, bFrom: 'x', bTo: 'y' }, t0).b).toBeNull()
  })

  it('calls the second range wrong only for a press that asked for a comparison', () => {
    expect(runWindows(base, 1_000_000).bBad).toBe(false)
    expect(runWindows({ ...base, compare: true, bFrom: 'now-2h', bTo: 'now-1h' }, 1_000_000_000).bBad).toBe(false)
    expect(runWindows({ ...base, compare: true, bFrom: 'now-1h', bTo: 'now-2h' }, 1_000_000_000).bBad).toBe(true)
  })
})
