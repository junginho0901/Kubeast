import { describe, expect, it } from 'vitest'

import { parseTime, refreshSeconds, resolveRange } from './timeRange'
import { drawnPanels, gridPlace, sectionsOf, utcOffsetSec } from './layout'

// The view's time range, refresh and grid: Grafana's relative times, a refresh of at least 10 s, and
// the 24-column grid in sections under the rows.

const NOW = Date.UTC(2026, 11, 3, 6, 30, 15, 500)

describe('the time range', () => {
  it("reads Grafana's relative times, roundings and absolute times", () => {
    expect(parseTime('now', NOW)).toBe(NOW)
    expect(parseTime('now-6h', NOW)).toBe(NOW - 6 * 3_600_000)
    expect(parseTime('now-1d/d', NOW, false, 'utc')).toBe(Date.UTC(2026, 11, 2))
    expect(parseTime('now-1d/d', NOW, true, 'utc')).toBe(Date.UTC(2026, 11, 3) - 1)
    expect(parseTime('now-1M', NOW, false, 'utc')).toBe(Date.UTC(2026, 10, 3, 6, 30, 15, 500))
    expect(parseTime('2026-12-01T00:00:00Z', NOW)).toBe(Date.UTC(2026, 11, 1))
    expect(parseTime('1764547200000', NOW)).toBe(1764547200000)
    expect([parseTime('now-6x', NOW), parseTime('later', NOW), parseTime('', NOW)]).toEqual([null, null, null])
  })

  it('resolves a range only when it ends after it starts, and says whether a refresh moves it', () => {
    expect(resolveRange({ from: 'now-6h', to: 'now' }, NOW)).toEqual({ fromMs: NOW - 6 * 3_600_000, toMs: NOW, relative: true })
    expect(resolveRange({ from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }, NOW)?.relative).toBe(false)
    expect(resolveRange({ from: 'now', to: 'now-1h' }, NOW)).toBeNull()
  })

  it('refreshes at least every 10 s, and not at all when off', () => {
    expect(['', '5s', '10s', '30s', '1m', '2h', 'bad', '0s'].map(refreshSeconds)).toEqual([0, 10, 10, 30, 60, 7200, 0, 0])
  })

  it('aligns in the dashboard time zone', () => {
    expect(utcOffsetSec('utc', NOW)).toBe(0)
    expect(utcOffsetSec('Asia/Seoul', NOW)).toBe(9 * 3600)
    expect(utcOffsetSec('America/New_York', NOW)).toBe(-5 * 3600)
    expect(utcOffsetSec('browser', NOW)).toBe(-new Date(NOW).getTimezoneOffset() * 60)
  })
})

describe('the grid', () => {
  const layout = {
    items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 12, y: 0, w: 12, h: 8 }],
    rows: [
      { title: 'Pods', y: 8, collapsed: false, items: [{ panel: 'c', x: 0, y: 9, w: 24, h: 6 }] },
      { title: 'Nodes', y: 15, collapsed: true, items: [{ panel: 'd', x: 0, y: 30, w: 8, h: 4 }, { panel: 'e', x: 8, y: 30, w: 30, h: 4 }] },
    ],
  }

  it('puts the panels above the first row first, then each row with its own, a folded row\'s inside it', () => {
    const sections = sectionsOf(layout)
    expect(sections.map((s) => [s.row?.title ?? null, s.items.map((i) => i.panel), s.top])).toEqual([[null, ['a', 'b'], 0], ['Pods', ['c'], 9], ['Nodes', ['d', 'e'], 30]])
    expect(drawnPanels(sections, (s) => !!s.row?.collapsed)).toEqual(['a', 'b', 'c'])
    expect(drawnPanels(sections, () => false)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('places a panel on its cells from the top of its section, kept inside the 24 columns', () => {
    const [, , nodes] = sectionsOf(layout)
    expect(nodes.items.map((i) => gridPlace(i, nodes.top))).toEqual([{ col: '1 / span 8', row: '1 / span 4', h: 4 }, { col: '9 / span 16', row: '1 / span 4', h: 4 }])
  })
})
