import { describe, expect, it } from 'vitest'

import appMapRead from '../appMap/appMapRead.ts?raw'
import servicePage from './ServiceMapPage.tsx?raw'
import { renewedWindow } from './heldWindow'
import { rangeWindow } from './serviceMap'

describe('the window a map screen holds', () => {
  const t0 = Date.parse('2026-12-13T10:30:20.000Z')
  const held = rangeWindow('1h', t0)

  it('is the same within its minute: a press asks again for the same key', () => {
    expect(renewedWindow('1h', held, t0 + 30_000).changed).toBe(false)
  })

  it('moves on only when a press comes in a later minute, to the window of that time', () => {
    const r = renewedWindow('1h', held, t0 + 61_000)
    expect(r.changed).toBe(true)
    expect(r.window).toEqual(rangeWindow('1h', t0 + 61_000))
  })

  it('is not worked out from the clock on each render in either screen', () => {
    expect(appMapRead).not.toMatch(/rangeWindow\(range, Date\.now\(\)\)/)
    expect(servicePage).not.toMatch(/rangeWindow\(range, Date\.now\(\)\)/)
  })
})
