import { mount, type Mounted } from '@/testing/renderTest'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from './App'

// Set up and the consent screen stand outside the console's frame: a file of theirs that cannot be read is said on the
// page. A reload would ask for the same file again, and again.

const seen = vi.hoisted(() => ({ at: '/setup', reload: vi.fn() }))
// what Vite does for a file it cannot fetch: the page's preload error first, then the rejected import
const unread = vi.hoisted(() => async (): Promise<never> => {
  const { onPreloadError } = await import('./utils/quietImport')
  onPreloadError(seen.reload)
  throw new Error('Failed to fetch dynamically imported module')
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
  it.each(['/setup', '/oauth/consent'])('says so on %s and does not reload the page', async (at) => {
    seen.at = at
    seen.reload.mockClear()
    m = await mount(createElement(App) as never)
    for (let i = 0; i < 5; i++) await m.settle()
    expect(seen.reload).not.toHaveBeenCalled()
    expect(m.find('screen-boundary')).not.toBeNull()
  })
})
