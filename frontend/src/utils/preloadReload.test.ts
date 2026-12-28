import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { onPreloadError, quietImport, watchLeaving } from './quietImport'

// A file that cannot be read reloads the page to get the new index.html: once for a file, not for as long as it cannot be read.

const kept = new Map<string, string>()
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
const reload = vi.fn()
const unread = (file: string) => new Error(`Failed to fetch dynamically imported module: https://x/assets/${file}`)
const build = (entry: string) => vi.stubGlobal('document', { querySelector: () => ({ getAttribute: () => `/assets/${entry}` }) })

// the event, and the task after it
const failed = (error: Error) => {
  onPreloadError(error, reload)
  vi.advanceTimersByTime(1)
}

beforeEach(() => {
  vi.useFakeTimers()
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
    for (let i = 0; i < 5; i++) {
      failed(unread('A-1.js'))
      vi.advanceTimersByTime(3_600_000)
    }
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('is made for a later deploy, also right after another one', () => {
    failed(unread('A-1.js'))
    build('index-2.js')
    failed(unread('A-2.js'))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('is made once for a build where the error names no file', () => {
    for (const entry of ['index-1.js', 'index-1.js', 'index-2.js', 'index-2.js']) {
      build(entry)
      failed(new TypeError('Importing a module script failed.'))
    }
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('ends where two builds answer in turn', () => {
    for (let i = 0; i < 10; i++) {
      build(`index-${i % 2}.js`)
      failed(unread(`A-${i % 2}.js`))
    }
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['storage is off', () => { vi.stubGlobal('window', { get sessionStorage(): never { throw new Error('denied') } }) }],
    ['nothing can be written', () => { vi.stubGlobal('window', { sessionStorage: { ...storage, setItem: () => { throw new Error('quota') } } }) }],
  ])('is not made where %s: nothing would stop the next one', (_, off) => {
    off()
    failed(unread('A-1.js'))
    expect(reload).not.toHaveBeenCalled()
  })

  // as Vite does it: the event, then the import rejected with the same error
  const asked = async (error: Error): Promise<never> => {
    await Promise.resolve()
    onPreloadError(error, reload)
    throw error
  }

  it('is not made for a quiet import, and takes nothing from the file', async () => {
    await expect(quietImport(() => asked(unread('A-1.js')).then((m) => m))).rejects.toThrow('A-1.js')
    vi.advanceTimersByTime(1)
    expect(reload).not.toHaveBeenCalled()
    failed(unread('A-1.js'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('is not made, nor counted, while the page is being left', () => {
    const heard = new Map<string, () => void>()
    vi.stubGlobal('window', { sessionStorage: storage, addEventListener: (name: string, f: () => void) => { heard.set(name, f) } })
    watchLeaving()
    heard.get('beforeunload')!()
    failed(unread('A-1.js'))
    expect(reload).not.toHaveBeenCalled()
    // the person stayed
    vi.advanceTimersByTime(10_000)
    failed(unread('A-1.js'))
    expect(reload).toHaveBeenCalledTimes(1)
    heard.get('pagehide')!()
    vi.advanceTimersByTime(3_600_000)
    failed(unread('B-1.js'))
    expect(reload).toHaveBeenCalledTimes(1)
    heard.get('pageshow')!()
    failed(unread('B-1.js'))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('is made for another file while a quiet import is still on its way', async () => {
    void quietImport(() => new Promise(() => {}))
    await expect(asked(unread('Page-1.js'))).rejects.toThrow('Page-1.js')
    vi.advanceTimersByTime(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
