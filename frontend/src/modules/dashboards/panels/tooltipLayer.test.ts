import { describe, expect, it } from 'vitest'

import tablePanel from './TablePanel.tsx?raw'
import timeseries from './TimeseriesPanel.tsx?raw'
import { anchorOnScreen } from './pointerMath'

const layers = (src: string, from: RegExp): number[] => [...src.matchAll(from)].map((m) => Number(m[1]))

describe('the graph tooltip against its neighbours', () => {
  it('sits above the sticky head and foot of a table panel beside it (they are drawn at 20)', () => {
    const tip = layers(timeseries, /fixed z-(\d+) w-max rounded-md/g)
    const sticky = layers(tablePanel, /sticky (?:top|bottom)-0 z-(\d+)/g)
    expect(tip).toHaveLength(1)
    expect(sticky.length).toBeGreaterThan(0)
    for (const z of sticky) expect(tip[0]).toBeGreaterThan(z)
  })

  it('stays under the windows and the drawer (the floating chat and the menu start at 1300)', () => {
    expect(layers(timeseries, /fixed z-(\d+) w-max rounded-md/g)[0]).toBeLessThan(100)
  })

  it('measures nothing when no tooltip box is open', () => {
    const place = timeseries.slice(timeseries.indexOf('const place = () => {'))
    expect(place.indexOf('if (!box')).toBeGreaterThan(-1)
    expect(place.indexOf('if (!box')).toBeLessThan(place.indexOf('rectOf(plotHost.current)'))
  })
})

describe('a pinned tooltip whose graph left the window', () => {
  const win = { width: 1000, height: 800 }
  it('is on screen while its point is in the window', () => {
    expect(anchorOnScreen({ x: 10, y: 10 }, win)).toBe(true)
    expect(anchorOnScreen({ x: 1000, y: 800 }, win)).toBe(true)
  })
  it('is hidden once the point is above, below or beside the window', () => {
    for (const p of [{ x: 50, y: -40 }, { x: 50, y: 900 }, { x: -3, y: 20 }, { x: 1200, y: 20 }]) expect(anchorOnScreen(p, win)).toBe(false)
  })
})
