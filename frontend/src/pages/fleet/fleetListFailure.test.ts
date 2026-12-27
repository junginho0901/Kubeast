import { afterEach, describe, expect, it, vi } from 'vitest'

// The Fleet screen whose cluster list could not be read tells the floating chat so.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: () => {} }) }))
const chat = vi.hoisted(() => ({ layer: null as { summary: string; data?: Record<string, unknown> } | null }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: typeof chat.layer) => { chat.layer = input } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: {}, isPlaceholderData: false }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import Fleet from '../Fleet'

client.defaults.adapter = async () => {
  throw Object.assign(new Error('500'), { response: { status: 500, data: { detail: 'store down' } } })
}

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('Fleet without its cluster list', () => {
  it('tells the chat the list could not be read, with the reason and no count', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
    mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: queries }, createElement(Fleet))))
    // the list is asked once more before it is called failed
    await act(async () => { await vi.waitFor(() => expect(chat.layer).not.toBeNull(), { timeout: 20_000, interval: 100 }) })
    expect(chat.layer?.summary).toContain('store down')
    expect(chat.layer?.summary).not.toMatch(/\d+ clusters/)
    expect(chat.layer?.data).toMatchObject({ failed: { status: 500, reason: 'store down' } })
  })
})
