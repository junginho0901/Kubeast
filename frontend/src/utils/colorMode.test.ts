import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COLOR_MODE_KEY, COLOR_MODES, editorTheme, getColorMode, restoreColorMode, searchTheme, setColorMode, terminalContrast } from './colorMode'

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

  it('keeps contrast in the browser and puts it on <html>', () => {
    setColorMode('contrast')
    expect(store.get(COLOR_MODE_KEY)).toBe('contrast')
    expect(dataset.colorMode).toBe('contrast')
    expect(getColorMode()).toBe('contrast')
  })

  it('lists the modes with default first and contrast last', () => {
    expect(COLOR_MODES).toEqual(['default', 'dark', 'light', 'contrast'])
  })

  it('public/color-mode.js takes the stored values of every mode but default', () => {
    const file = readFileSync(join(process.cwd(), 'public', 'color-mode.js'), 'utf8')
    const taken = [...file.matchAll(/mode === '(\w+)'/g)].map((m) => m[1])
    expect(taken).toEqual(COLOR_MODES.filter((m) => m !== 'default'))
  })

  it('terminals ask xterm for 7:1 in contrast only, and the editors take hc-light there', () => {
    expect(COLOR_MODES.map(terminalContrast)).toEqual([1, 1, 1, 7])
    expect(COLOR_MODES.map((m) => editorTheme(m, 'vs-dark'))).toEqual(['vs-dark', 'vs-dark', 'vs', 'hc-light'])
    expect(editorTheme('contrast', 'vs')).toBe('vs')
    expect(editorTheme('contrast', undefined)).toBeUndefined()
    expect(COLOR_MODES.map(searchTheme)).toEqual(['kubeast-search', 'kubeast-search', 'kubeast-search-light', 'kubeast-search-contrast'])
  })

  it('default removes the stored value and the attribute', () => {
    setColorMode('dark')
    setColorMode('default')
    expect(store.has(COLOR_MODE_KEY)).toBe(false)
    expect('colorMode' in dataset).toBe(false)
    expect(getColorMode()).toBe('default')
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
      restoreColorMode()
      expect(dataset.colorMode).toBe('light')
      expect(writes).toBe(0)
    })

    it('writes nothing with no mode stored and none on <html>', () => {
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
