import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react', async (actual) => ({ ...(await actual<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))

import { srcSources } from '@/testing/srcFiles'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

import { drawnPanel, FROM_NOW_MS, useDrawnPanel } from './drawnPanel'
import { formatField } from './format'
import type { Panel } from './model'
import { csvOfTable } from './panels/csv'
import { tickText } from './panels/timeseries'
import { looksLikeSeconds } from './edit/unit/units'

const panel = (unit: string): Panel => ({ kind: 'stat', queries: [], fieldDefaults: { unit } })

describe('the panel as it is drawn', () => {
  it('is the panel itself where no unit writes a date', () => {
    for (const unit of ['bytes', 'dtdurations', 'clocks', 'widgets']) {
      const p = panel(unit)
      expect(drawnPanel(p, 'utc', 5), unit).toBe(p)
    }
  })

  it('carries the dashboard’s zone for a date unit, an override’s and a time: format too, and keeps the panel as it was', () => {
    const own = panel('dateTimeAsIso')
    expect(formatField(0, drawnPanel(own, 'Asia/Seoul', 5).fieldDefaults).text).toBe('1970-01-01 09:00:00')
    expect(own.fieldDefaults).toEqual({ unit: 'dateTimeAsIso' })
    const over: Panel = { ...panel('bytes'), overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { unit: 'time:HH:mm' } }] }
    expect(drawnPanel(over, 'America/New_York', 5).fieldDefaults).toMatchObject({ zone: 'America/New_York', nowMs: 5 })
  })

  it('is written by no panel body without its field', () => {
    const bare = srcSources().filter((f) => f.rel.includes('modules/dashboards/panels/') && /\bformatValue\(/.test(f.text)).map((f) => f.rel)
    expect(bare).toEqual([])
  })
})

describe('a time from now on a screen', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    fakeUnmount()
    vi.useRealTimers()
  })

  const fromNow = panel('dateTimeFromNow')
  const draw = (p: Panel, watched: boolean) => fakeRender(() => useDrawnPanel(p, 'utc', undefined, watched, 1))
  const text = (p: Panel) => formatField(1_000_000, p.fieldDefaults).text

  it('is written again every 30 seconds while watched', () => {
    expect(text(draw(fromNow, true))).toBe('a few seconds ago')
    vi.advanceTimersByTime(FROM_NOW_MS * 2)
    expect(text(draw(fromNow, true))).toBe('a minute ago')
  })

  it('runs no clock while the panel is not watched, and writes it at once when it is again', () => {
    draw(fromNow, false)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(3_600_000)
    draw(fromNow, true)
    vi.advanceTimersByTime(0)
    expect(text(draw(fromNow, true))).toBe('an hour ago')
    draw(fromNow, false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs no clock for a panel with no such unit', () => {
    draw(panel('dateTimeAsIso'), true)
    draw(panel('bytes'), true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the date units elsewhere', () => {
  it('keeps the zeros of a date on an axis', () => {
    expect(tickText(500, 'time:HH:mm:ss.SSS', undefined, { zone: 'utc' })).toBe('00:00:00.500')
    expect(tickText(0.5, 'none')).toBe('0.5')
  })

  it('writes the shown text into a table’s CSV and no unit in its heading', () => {
    const columns = [{ key: 'a', label: 'At', numeric: true }, { key: 'b', label: 'Size', numeric: true }]
    const rows = [{ cells: { a: '1970-01-01 00:00:00', b: '1 B' }, numbers: { a: 0, b: 1 } }]
    const csv = csvOfTable(columns as never, rows as never, (c) => (c.key === 'a' ? { unit: 'dateTimeAsIso', shown: true, plain: () => '1970-01-01 00:00:00' } : { unit: 'bytes', plain: () => '1 B' }))
    expect(csv).toBe('At,Size (bytes)\r\n1970-01-01 00:00:00,1\r\n')
  })

  it('says when a date unit is given what reads as seconds', () => {
    const frames = [{ values: [1_798_465_318, null] }]
    expect(looksLikeSeconds('dateTimeAsIso', frames)).toBe(true)
    expect(looksLikeSeconds('bytes', frames)).toBe(false)
    expect(looksLikeSeconds('dateTimeAsIso', [{ values: [1_798_465_318_000] }])).toBe(false)
  })
})
