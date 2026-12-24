import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { baseColorMode, brandIcon, COLOR_MODE_KEY, COLOR_MODES, forgetColorModeChoiceMadeHere, getColorMode, modeFor, restoreColorMode, setColorMode } from './colorMode'

let store: Map<string, string>
let dataset: Record<string, string>

beforeEach(() => {
  store = new Map()
  dataset = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  vi.stubGlobal('document', { documentElement: { dataset } })
})

afterEach(() => vi.unstubAllGlobals())

describe('color mode', () => {
  it('is default with nothing stored or an unknown value', () => {
    expect(getColorMode()).toBe('default')
    store.set(COLOR_MODE_KEY, 'sepia')
    expect(getColorMode()).toBe('default')
  })

  it('keeps dark in the browser and puts it on <html>', () => {
    setColorMode('dark')
    expect(store.get(COLOR_MODE_KEY)).toBe('dark')
    expect(dataset.colorMode).toBe('dark')
    expect(getColorMode()).toBe('dark')
  })

  it('default is stored as a choice and takes the attribute off', () => {
    setColorMode('dark')
    setColorMode('default')
    expect(store.get(COLOR_MODE_KEY)).toBe('default')
    expect('colorMode' in dataset).toBe(false)
    expect(getColorMode()).toBe('default')
  })

  it('an accent mode is kept by its name and puts its ground and its accent on <html>', () => {
    setColorMode('carrot-dark')
    expect(store.get(COLOR_MODE_KEY)).toBe('carrot-dark')
    expect(dataset).toEqual({ colorMode: 'dark', accent: 'carrot', seedColorMode: 'dark-only' })
    expect(getColorMode()).toBe('carrot-dark')
    setColorMode('carrot')
    expect(dataset).toEqual({ colorMode: 'light', accent: 'carrot', seedColorMode: 'light-only' })
    setColorMode('light')
    expect(dataset).toEqual({ colorMode: 'light', seedColorMode: 'light-only' })
    expect(COLOR_MODES.map(baseColorMode)).toEqual(['default', 'dark', 'light', 'hc', 'light', 'dark', 'light', 'dark'])
  })

  it('puts a brightness and a point colour together as one mode', () => {
    expect(modeFor('light', 'green')).toBe('green')
    expect(modeFor('dark', 'carrot')).toBe('carrot-dark')
    expect(modeFor('dark', 'blue')).toBe('dark')
    expect(modeFor('hc', 'green')).toBe('hc')
    expect(modeFor('default', 'carrot')).toBe('default')
  })

  it('draws the icon in the accent colour, and keeps the file without one', () => {
    expect(brandIcon()).toBe('/icon.svg')
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => ' #ff6600' }))
    expect(brandIcon()).toBe('/icon.svg')
    setColorMode('carrot')
    expect(decodeURIComponent(brandIcon())).toContain('fill="#ff6600"')
  })

  it('still changes the page when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    })
    setColorMode('dark')
    expect(dataset.colorMode).toBe('dark')
    // the choice is kept in this page's memory, so the Account page shows what the page is
    expect(getColorMode()).toBe('dark')
    forgetColorModeChoiceMadeHere()
    expect(getColorMode()).toBe('default')
  })

  describe('the app start, after public/color-mode.js', () => {
    // counts every write to <html data-color-mode>
    let writes: number
    beforeEach(() => {
      writes = 0
      const counted = new Proxy(dataset, {
        set(t, k, v) {
          writes++
          return Reflect.set(t, k, v)
        },
        deleteProperty(t, k) {
          writes++
          return Reflect.deleteProperty(t, k)
        },
      })
      vi.stubGlobal('document', { documentElement: { dataset: counted } })
    })

    it('puts the stored mode on <html> when color-mode.js did not run', () => {
      store.set(COLOR_MODE_KEY, 'dark')
      restoreColorMode()
      expect(dataset.colorMode).toBe('dark')
      store.set(COLOR_MODE_KEY, 'light')
      restoreColorMode()
      expect(dataset.colorMode).toBe('light')
    })

    it('writes nothing when color-mode.js put the stored mode there', () => {
      store.set(COLOR_MODE_KEY, 'light')
      dataset.colorMode = 'light'
      dataset.seedColorMode = 'light-only'
      writes = 0
      restoreColorMode()
      expect(dataset.colorMode).toBe('light')
      expect(writes).toBe(0)
    })

    it('writes nothing with no mode stored and none on <html>', () => {
      dataset.seedColorMode = 'dark-only'
      writes = 0
      restoreColorMode()
      expect('colorMode' in dataset).toBe(false)
      expect(writes).toBe(0)
    })

    it('takes a mode off <html> that the storage no longer holds', () => {
      dataset.colorMode = 'dark'
      restoreColorMode()
      expect('colorMode' in dataset).toBe(false)
    })
  })
})

describe('public/color-mode.js and utils/colorMode.ts', () => {
  it('put the same on <html> for every stored mode', () => {
    const script = readFileSync(join(process.cwd(), 'public', 'color-mode.js'), 'utf8')
    for (const mode of COLOR_MODES) {
      store.set(COLOR_MODE_KEY, mode)
      new Function(script)()
      const first = { ...dataset }
      for (const key of Object.keys(dataset)) delete dataset[key]
      setColorMode(mode)
      expect(first, mode).toEqual(dataset)
      for (const key of Object.keys(dataset)) delete dataset[key]
    }
  })
})
