import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { DRAWN_CUSTOM_KEYS, DRAWN_OVERRIDE_KEYS } from './common'

// The 58 published dashboards of the importer's corpus set these override properties and panel draw settings (the Go
// corpus test writes the counts into SUMMARY.txt). Each is either drawn by the time series panel and the field reader or
// on the lists below, which may only shrink: a key made to draw leaves its list and joins DRAWN_*_KEYS in common.ts.
// A key that is new to the corpus and drawn by nobody fails here, so it is decided on, not lost.

const SUMMARY = resolve(process.cwd(), '../services/dashboards-service-go/internal/importer/grafana/testdata/corpus/SUMMARY.txt')

// the table's keys belong to the table panel (cell type, width, align, hidden columns), the axis ones to the axis work
const OVERRIDE_NOT_DRAWN = ['custom.align', 'custom.cellOptions', 'custom.displayMode', 'custom.hidden', 'custom.width', 'mappings']
const CUSTOM_NOT_DRAWN = [
  'align', 'cellOptions', 'displayMode', 'filterable', 'footer', 'gradientMode', 'hideFrom', 'insertNulls', 'inspect', 'minWidth', 'wrapText',
]

function corpusKeys(kind: 'override' | 'custom'): string[] {
  return readFileSync(SUMMARY, 'utf8').split('\n')
    .map((l) => l.split('\t'))
    .filter((c) => c[0] === 'setting' && c[1] === kind)
    .map((c) => c[2])
}

describe('the corpus keys the panels do not draw', () => {
  it('lists the override properties no panel draws, and only those', () => {
    const keys = corpusKeys('override')
    expect(keys.length).toBeGreaterThan(10)
    expect(keys.filter((k) => !DRAWN_OVERRIDE_KEYS.includes(k)).sort()).toEqual(OVERRIDE_NOT_DRAWN)
    expect(OVERRIDE_NOT_DRAWN.filter((k) => DRAWN_OVERRIDE_KEYS.includes(k))).toEqual([])
  })

  it('lists the panel draw settings no panel draws, and only those', () => {
    const keys = corpusKeys('custom')
    expect(keys.length).toBeGreaterThan(10)
    expect(keys.filter((k) => !DRAWN_CUSTOM_KEYS.includes(k)).sort()).toEqual(CUSTOM_NOT_DRAWN)
    expect(CUSTOM_NOT_DRAWN.filter((k) => DRAWN_CUSTOM_KEYS.includes(k))).toEqual([])
  })

  it('draws the series overrides the corpus sets most (line style, transform, stacking, hideFrom)', () => {
    const keys = corpusKeys('override')
    for (const k of ['custom.lineStyle', 'custom.transform', 'custom.stacking', 'custom.hideFrom', 'custom.fillOpacity', 'custom.lineWidth']) {
      expect(keys).toContain(k)
      expect(DRAWN_OVERRIDE_KEYS).toContain(k)
    }
  })
})
