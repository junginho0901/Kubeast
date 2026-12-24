import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import en from '../locales/en.json'
import ko from '../locales/ko.json'

const here = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

describe('Drilldown wiring', () => {
  const body = here('./Drilldown.tsx')
  it('reads nothing while closed and calls no model on its own', () => {
    expect(body).toContain('{open && <DrilldownBody')
    expect(body).not.toContain("'/ai/")
    expect(body).toContain('openFloatingChatWith')
  })
  it('sits under the signal screens only where a source is on', () => {
    const s = here('../signals/SignalScreen.tsx')
    expect(s.indexOf('signalOn(sources, screen)')).toBeLessThan(s.indexOf('<Drilldown'))
    expect(s).toContain('<Drilldown screen={screen} />')
  })
  it('cuts a panel that asks for its largest series after the transformations', () => {
    expect(here('../PanelFrame.tsx')).toContain('topSeriesOf(resultToDraw(')
  })
  it('ranks the RED rows knowing whether the store cut series from its answers', () => {
    expect(body).toContain('redRows(read.result.frames, undefined, more > 0, ')
  })
  it('keeps the strings in both catalogs with the same keys', () => {
    const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v ? keys(v, `${p}${k}.`) : [`${p}${k}`])).sort()
    expect(keys(ko.dashboards.signal.drilldown)).toEqual(keys(en.dashboards.signal.drilldown))
  })
  it('limits the AI layer to names', () => {
    const layer = here('./redLayer.ts')
    expect(layer).toContain("order: 'impact'")
    expect(layer).not.toMatch(/data: \{[^}]*(rate|p95|errorRatio)/)
  })
})
