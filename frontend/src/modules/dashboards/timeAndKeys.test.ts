import { describe, expect, it } from 'vitest'

import { fanCells, fanLabels, fanModeOf, fanParam, narrowTo, FAN_MAX_CELLS } from './fanOut'
import type { Panel } from './model'
import type { PanelResult } from './panels/common'
import { annoWindow, ANNO_WINDOW_DEFAULT_MS } from './panels/annoWindow'
import { uniqueHeadings, csvOf } from './panels/csv'
import { dashLinkOptions, dashListHref } from './panels/dashListLink'
import { SHORTCUTS, keyOutcome, shortcutOf, type KeyInfo, type Shortcut } from './shortcuts'
import { panelTimeProblem, parseRangeClip, rangeClip, withPanelTime, zoomedIn } from './timeKeys'

const key = (k: string, mods: Partial<KeyInfo> = {}): KeyInfo => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })
const all: Shortcut[] = SHORTCUTS.map((s) => s.id)
const chord = (first: string, second: string) => {
  const a = keyOutcome(null, key(first), 'view', false, () => true)
  return keyOutcome(a.armed, key(second), 'view', false, () => true).which
}

describe('the view keys of Grafana that this console also answers to', () => {
  it('opens large and inspects with one key, finds with f, and leaves e to Edit', () => {
    expect(shortcutOf(key('v'), 'view', false)).toBe('viewPanel')
    expect(shortcutOf(key('i'), 'view', false)).toBe('inspect')
    expect(shortcutOf(key('f'), 'view', false)).toBe('jump')
    expect(shortcutOf(key('e'), 'view', false)).toBe('edit')
  })

  it('answers p u, p d, p r, d e, d s, t c, t v and t +', () => {
    expect(chord('p', 'u')).toBe('sharePanel')
    expect(chord('p', 'd')).toBe('duplicatePanel')
    expect(chord('p', 'r')).toBe('removePanel')
    // Grafana's panel keys: `v` opens large, `p v` pastes
    expect(chord('p', 'v')).toBe('pastePanel')
    expect(chord('d', 'e')).toBe('expandRows')
    expect(chord('d', 's')).toBe('dashSettings')
    expect(chord('t', 'c')).toBe('copyTime')
    expect(chord('t', 'v')).toBe('pasteTime')
    const armed = keyOutcome(null, key('t'), 'view', false, () => true).armed
    expect(keyOutcome(armed, key('+', { shiftKey: true }), 'view', false, () => true).which).toBe('zoomIn')
    expect(keyOutcome(armed, key('c', { shiftKey: true }), 'view', false, () => true).which).toBeNull()
  })

  it('has a help row for each new shortcut', () => {
    for (const id of ['duplicatePanel', 'removePanel', 'expandRows', 'dashSettings', 'copyTime', 'pasteTime', 'zoomIn'] as Shortcut[]) expect(all).toContain(id)
  })
})

describe('the time keys', () => {
  it('halves the range around its middle', () => {
    expect(zoomedIn({ fromMs: 0, toMs: 4000 })).toEqual({ fromMs: 1000, toMs: 3000 })
  })

  it('copies a range as text and reads that text back, and nothing else', () => {
    const r = { fromMs: 1_700_000_000_000, toMs: 1_700_000_600_000 }
    expect(parseRangeClip(rangeClip(r))).toEqual(r)
    expect(parseRangeClip('now-1h')).toBeNull()
    expect(parseRangeClip('{"from":"a","to":2}')).toBeNull()
  })

  it('lays the viewer’s own time over the panel and leaves the saved panel alone', () => {
    const panel: Panel = { kind: 'timeseries', ext: { timeFrom: '6h', other: 1 } }
    const over = withPanelTime(panel, { timeFrom: '1h', timeShift: '1d' })
    expect(over.ext).toEqual({ timeFrom: '1h', timeShift: '1d', other: 1 })
    expect(panel.ext).toEqual({ timeFrom: '6h', other: 1 })
    expect(withPanelTime(panel, undefined)).toBe(panel)
    expect(panelTimeProblem({ timeFrom: 'soon', timeShift: '1d' })).toEqual({ timeFrom: 'dashboards.panelTime.badSpan' })
  })
})

describe('the dashboard list link', () => {
  it('carries the time range and the variables only when the options ask', () => {
    const vars = [{ name: 'ns', values: ['a', 'b'] }]
    const range = { fromMs: 1000, toMs: 5000 }
    expect(dashListHref('d 1', dashLinkOptions({}), range, vars)).toBe('/dashboards/d%201')
    expect(dashListHref('d1', dashLinkOptions({ keepTime: true }), range, vars)).toBe('/dashboards/d1?from=1000&to=5000')
    expect(dashListHref('d1', dashLinkOptions({ includeVars: true }), range, vars)).toBe('/dashboards/d1?var-ns=a&var-ns=b')
  })
})

describe('the annotations list click', () => {
  it('moves the dashboard to a span around the row, 10 minutes each side unless the options say', () => {
    const at = 1_000_000_000
    expect(annoWindow(at, undefined, at + 1e9)).toEqual({ fromMs: at - ANNO_WINDOW_DEFAULT_MS, toMs: at + ANNO_WINDOW_DEFAULT_MS })
    expect(annoWindow(at, { navigateBefore: '1h', navigateAfter: '30m' }, at + 1e9)).toEqual({ fromMs: at - 3_600_000, toMs: at + 1_800_000 })
    expect(annoWindow(at, undefined, at).toMs).toBe(at)
  })
})

describe('CSV headings', () => {
  it('tells equal names apart', () => {
    expect(uniqueHeadings(['up', 'up', 'up', 'time'])).toEqual(['up', 'up (2)', 'up (3)', 'time (2)'])
    const result: PanelResult = { frames: [
      { refId: 'A', name: 'cpu', labels: {}, times: [1], values: [1] },
      { refId: 'B', name: 'cpu', labels: {}, times: [1], values: [2] },
    ], moreSeries: 0, logs: [], logsTruncated: false }
    // the same name from two queries is written with its query first
    expect(csvOf(result)?.split('\r\n')[0]).toBe('time,A: cpu,B: cpu')
    // the same name from one query takes a number
    const one: PanelResult = { ...result, frames: [{ ...result.frames[0] }, { ...result.frames[1], refId: 'A' }] }
    expect(csvOf(one)?.split('\r\n')[0]).toBe('time,cpu,cpu (2)')
  })

  it('writes the query first when a name comes from several queries and a number when that is not enough', () => {
    expect(uniqueHeadings(['up', 'up', 'up'], ['A', 'B', 'B'])).toEqual(['A: up', 'B: up', 'B: up (2)'])
  })
})

describe('the fan-out of an enlarged panel', () => {
  const frame = (name: string, labels: Record<string, string>) => ({ refId: 'A', name, labels, times: [1], values: [1] })
  const result: PanelResult = { frames: [frame('a', { method: 'GET' }), frame('b', { method: 'POST' }), frame('c', { method: 'GET' }), frame('d', {})], moreSeries: 0, logs: [], logsTruncated: false }

  it('reads the mode from the address and writes it back', () => {
    expect(fanModeOf('series')).toEqual({ by: 'series' })
    expect(fanModeOf('label:method')).toEqual({ by: 'label', label: 'method' })
    expect(fanModeOf('label:')).toBeNull()
    expect(fanModeOf('x')).toBeNull()
    expect(fanParam(fanModeOf('label:method'))).toBe('label:method')
  })

  it('makes a cell per series or per label value and narrows the frames to it', () => {
    expect(fanCells(result.frames, { by: 'series' }).cells.map((c) => c.title)).toEqual(['a', 'b', 'c', 'd'])
    const byLabel = fanCells(result.frames, { by: 'label', label: 'method' })
    expect(byLabel.cells.map((c) => c.key)).toEqual(['', 'GET', 'POST'])
    expect(narrowTo(result, { by: 'label', label: 'method' }, 'GET').frames.map((f) => f.name)).toEqual(['a', 'c'])
    const keyOfB = fanCells(result.frames, { by: 'series' }).cells[1].key
    expect(narrowTo(result, { by: 'series' }, keyOfB).frames.map((f) => f.name)).toEqual(['b'])
    expect(fanLabels(result.frames)).toEqual(['method'])
  })

  it('draws at most FAN_MAX_CELLS cells and counts the rest', () => {
    const many: PanelResult = { ...result, frames: Array.from({ length: FAN_MAX_CELLS + 3 }, (_, i) => frame(`s${i}`, {})) }
    const out = fanCells(many.frames, { by: 'series' })
    expect(out.cells).toHaveLength(FAN_MAX_CELLS)
    expect(out.more).toBe(3)
  })
})
