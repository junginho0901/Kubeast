import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { onPreloadError } from './quietImport'

// A file that cannot be read reloads the page to get the new index.html: once for a file, not for as long as it cannot be read.

const kept = new Map<string, string>()
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
const reload = vi.fn()
const unread = (file: string) => new Error(`Failed to fetch dynamically imported module: https://x/assets/${file}`)
const build = (entry: string) => vi.stubGlobal('document', { querySelector: () => ({ getAttribute: () => `/assets/${entry}` }) })

beforeEach(() => {
  kept.clear()
  reload.mockClear()
  vi.stubGlobal('window', { sessionStorage: storage })
  build('index-1.js')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the reload for a file that cannot be read', () => {
  it('is made once for a file, however long after the reload it fails again', () => {
    vi.useFakeTimers()
    for (let i = 0; i < 5; i++) {
      onPreloadError(unread('A-1.js'), reload)
      vi.advanceTimersByTime(3_600_000)
    }
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('is made for a later deploy, also right after another one', () => {
    onPreloadError(unread('A-1.js'), reload)
    build('index-2.js')
    onPreloadError(unread('A-2.js'), reload)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('is made once for a build where the error names no file', () => {
    for (const entry of ['index-1.js', 'index-1.js', 'index-2.js', 'index-2.js']) {
      build(entry)
      onPreloadError(new TypeError('Importing a module script failed.'), reload)
    }
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('ends where two builds answer in turn', () => {
    for (let i = 0; i < 10; i++) {
      build(`index-${i % 2}.js`)
      onPreloadError(unread(`A-${i % 2}.js`), reload)
    }
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['storage is off', () => { vi.stubGlobal('window', { get sessionStorage(): never { throw new Error('denied') } }) }],
    ['nothing can be written', () => { vi.stubGlobal('window', { sessionStorage: { ...storage, setItem: () => { throw new Error('quota') } } }) }],
  ])('is not made where %s: nothing would stop the next one', (_, off) => {
    off()
    onPreloadError(unread('A-1.js'), reload)
    expect(reload).not.toHaveBeenCalled()
  })
})
