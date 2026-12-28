import { mount, type Mounted } from '@/testing/renderTest'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from './App'

// Set up and the consent screen stand outside the console's frame: a file of theirs that cannot be read reloads the page
// once, and the page that comes back says so.

const seen = vi.hoisted(() => ({ at: '/setup', reload: vi.fn() }))
// what Vite does for a file it cannot fetch: the page's preload error first, then the rejected import
const unread = vi.hoisted(() => async (): Promise<never> => {
  const { onPreloadError } = await import('./utils/quietImport')
  const error = new Error('Failed to fetch dynamically imported module')
  onPreloadError(error, seen.reload)
  throw error
})

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('react-router-dom', async (original) => {
  const router = await original<typeof import('react-router-dom')>()
  return { ...router, BrowserRouter: ({ children }: { children: ReactNode }) => createElement(router.MemoryRouter, { initialEntries: [seen.at] }, children) }
})
const through = vi.hoisted(() => () => ({ default: ({ children }: { children: unknown }) => children }))
vi.mock('./components/RequireAuth', through)
vi.mock('./components/RequireAdmin', through)
vi.mock('./components/ConfirmProvider', through)
vi.mock('./contexts/ClusterProvider', () => ({ ClusterProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('./components/PageContextProvider', () => ({ PageContextProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('./components/Layout', () => ({ default: () => null }))
vi.mock('./pages/Setup', unread)
vi.mock('./pages/OAuthConsent', unread)

let m: Mounted | null = null
afterEach(async () => {
  await m?.unmount()
  m = null
})

describe('a screen outside the console whose file cannot be read', () => {
  it.each(['/setup', '/oauth/consent'])('reloads once on %s, then says so', async (at) => {
    seen.at = at
    seen.reload.mockClear()
    const kept = new Map<string, string>()
    Object.assign(window, { sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } })
    // the page the reload brings asks again (a module once mocked stays read, so it is asked here)
    const { onPreloadError } = await import('./utils/quietImport')
    m = await mount(createElement(App) as never)
    for (let i = 0; i < 5; i++) await m.settle()
    expect(seen.reload).toHaveBeenCalledTimes(1)
    onPreloadError(new Error('Failed to fetch dynamically imported module'), seen.reload)
    await new Promise((r) => setTimeout(r, 5))
    expect(seen.reload).toHaveBeenCalledTimes(1)
    expect(m.find('screen-boundary')).not.toBeNull()
  })
})
