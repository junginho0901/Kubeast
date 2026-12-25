import { afterEach, describe, expect, it, vi } from 'vitest'
import { dockHeight, LAYOUT_KEY, readDockSizes, saveDockSizes, splitMax, splitWidth } from './dockLayout'
import { isDockCycleKey, nextRegion } from './dockShortcut'

const stored = (value: string | null) => {
  const set = vi.fn()
  vi.stubGlobal('window', { localStorage: { getItem: () => value, setItem: set } })
  return set
}
afterEach(() => vi.unstubAllGlobals())

describe('the sizes kept', () => {
  it('reads two numbers, and the defaults for anything else', () => {
    stored(JSON.stringify({ dockHeight: 400, splitWidth: 500 }))
    expect(readDockSizes()).toEqual({ dockHeight: 400, splitWidth: 500 })
    for (const bad of [null, 'x', 'null', '{"dockHeight":"400","splitWidth":-1}']) {
      stored(bad)
      expect(readDockSizes()).toEqual({ dockHeight: 320, splitWidth: 480 })
    }
  })

  it('writes under one key, and goes on where storage is off', () => {
    const set = stored(null)
    saveDockSizes({ dockHeight: 336, splitWidth: 480 })
    expect(set).toHaveBeenCalledWith(LAYOUT_KEY, '{"dockHeight":336,"splitWidth":480}')
    vi.stubGlobal('window', { get localStorage(): never { throw new Error('off') } })
    expect(() => saveDockSizes({ dockHeight: 1, splitWidth: 1 })).not.toThrow()
    expect(readDockSizes().dockHeight).toBe(320)
  })

  it('holds the Dock between 160px and three quarters of the screen', () => {
    expect(dockHeight(320, 900)).toBe(320)
    expect(dockHeight(10, 900)).toBe(160)
    expect(dockHeight(9000, 900)).toBe(675)
    // a low screen: three quarters of it, under the 160px
    expect(dockHeight(320, 200)).toBe(150)
  })

  it('gives a Split only where the page keeps 640px beside it', () => {
    expect(splitWidth(480, splitMax(1600, 256))).toBe(480)
    expect(splitWidth(480, splitMax(1280, 256))).toBe(384)
    expect(splitWidth(100, splitMax(1600, 256))).toBe(360)
    expect(splitWidth(9000, splitMax(4000, 0))).toBe(3000)
    for (const [screen, left] of [[1023, 50], [1255, 256], [390, 0], [0, 0]]) expect(splitWidth(480, splitMax(screen, left))).toBeNull()
  })
})

describe('the key between the page, the Dock and the Split', () => {
  const key = { code: 'Backquote', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false }

  it('is Ctrl with the backtick key alone', () => {
    expect(isDockCycleKey(key)).toBe(true)
    for (const not of [{ ctrlKey: false }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }, { code: 'Slash' }]) {
      expect(isDockCycleKey({ ...key, ...not })).toBe(false)
    }
  })

  it('goes round, past a Split that is not drawn and a page that is covered', () => {
    expect([nextRegion('page', true, false), nextRegion('dock', true, false), nextRegion('split', true, false)]).toEqual(['dock', 'split', 'page'])
    expect(nextRegion('dock', false, false)).toBe('page')
    expect([nextRegion('dock', false, true), nextRegion('split', false, true), nextRegion('page', false, true)]).toEqual(['split', 'dock', 'dock'])
  })
})
