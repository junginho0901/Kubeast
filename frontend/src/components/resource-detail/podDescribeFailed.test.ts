import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A Pod drawer whose describe read failed keeps saying so: the parts it then draws from the object do not start the failed
// read again, which brought "Loading..." back and asked the server without end.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())

const reads = vi.hoisted(() => ({ describe: vi.fn() }))
vi.mock('@/services/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/services/api')>()
  return { ...real, api: new Proxy(real.api as unknown as Record<string, unknown>, { get: (at, key) => (key === 'describePod' ? reads.describe : typeof at[key as string] === 'function' ? async () => null : at[key as string]) }) }
})
vi.mock('@/hooks/usePrometheusQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/usePrometheusQuery')>()),
  usePrometheusQueries: () => ({ data: {}, isLoading: false, available: false, failure: null }),
  useClusterFeatures: () => ({ data: { podDebug: { enabled: true, images: ['busybox:1.37'] } } }),
}))
vi.mock('./useDrawerFollowsEvents', () => ({ useDrawerFollowsEvents: () => undefined }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { PageContextProvider } from '@/components/PageContextProvider'
import { byTestId, type FakeNode } from '@/testing/fakeDom'
import PodInfo from './PodInfo'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

describe('a Pod drawer whose describe read failed', () => {
  it('says why over what the object holds, and asks once', async () => {
    reads.describe.mockRejectedValue(new Error('the API server did not answer'))
    const container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rawJson = { metadata: { name: 'p', namespace: 'ns' }, spec: { containers: [{ name: 'app' }] }, status: { phase: 'Running' } }
    await act(async () => {
      root!.render(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
        createElement(MemoryRouter, null, createElement(PageContextProvider, null, createElement(PodInfo, { name: 'p', namespace: 'ns', rawJson }))))))
    })
    for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(byTestId(container, 'describe-failed')?.textContent).toContain('the API server did not answer')
    expect(reads.describe).toHaveBeenCalledTimes(1)
  })
})
