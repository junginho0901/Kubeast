// The page's own listener for a chunk that cannot be read: it reloads, except for an import its caller shows itself.

import { describe, expect, it, vi } from 'vitest'

vi.mock('react-dom/client', () => ({ default: { createRoot: () => ({ render: () => {} }) } }))
vi.mock('./App', () => ({ default: () => null }))
vi.mock('./i18n', () => ({}))
vi.mock('./services/queryDefaults', () => ({ readTimedOnReturn: () => {} }))
vi.mock('./services/refusedDown', () => ({ appQueryClient: () => ({}) }))
vi.mock('./utils/colorMode', () => ({ restoreColorMode: () => {} }))

describe('vite:preloadError', () => {
  it('reloads the page, but not while a quiet import is pending', async () => {
    const heard = new Map<string, (e: unknown) => void>()
    const reload = vi.fn()
    vi.stubGlobal('window', { addEventListener: (name: string, f: (e: unknown) => void) => { heard.set(name, f) }, location: { reload }, sessionStorage: { getItem: () => null, setItem: () => {} } })
    vi.stubGlobal('document', { getElementById: () => null, querySelector: () => null })
    await import('./main')
    const { quietImport } = await import('./utils/quietImport')
    let done = () => {}
    const pending = quietImport(() => new Promise<void>((r) => { done = r }))
    heard.get('vite:preloadError')!({})
    expect(reload).not.toHaveBeenCalled()
    done()
    await pending
    heard.get('vite:preloadError')!({})
    expect(reload).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
