import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { onPreloadError } from './quietImport'

// A file that cannot be read reloads the page to get the new index.html: once, not for as long as it cannot be read.

const kept = new Map<string, string>()
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
const reload = vi.fn()

beforeEach(() => {
  kept.clear()
  reload.mockClear()
  vi.stubGlobal('window', { sessionStorage: storage })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('the reload for a file that cannot be read', () => {
  it('is made once: the page that comes back and fails again stays', () => {
    onPreloadError(reload, 1_000)
    for (const at of [1_500, 30_000, 60_999]) onPreloadError(reload, at)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('is made again for a later deploy', () => {
    onPreloadError(reload, 1_000)
    onPreloadError(reload, 61_000)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('is made again where the clock was set back', () => {
    onPreloadError(reload, 500_000)
    onPreloadError(reload, 1_000)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['storage is off', () => { vi.stubGlobal('window', { get sessionStorage(): never { throw new Error('denied') } }) }],
    ['nothing can be written', () => { vi.stubGlobal('window', { sessionStorage: { ...storage, setItem: () => { throw new Error('quota') } } }) }],
  ])('is not made where %s: nothing would stop the next one', (_, off) => {
    off()
    onPreloadError(reload, 1_000)
    expect(reload).not.toHaveBeenCalled()
  })
})
