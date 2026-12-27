import { afterEach, describe, expect, it, vi } from 'vitest'

// The line under the log search says the range of the search on screen, not the one picked since.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, d?: string, o?: Record<string, unknown>) => String(d ?? _).replace(/\{\{(\w+)\}\}/g, (__, k) => String(o?.[k])) }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { logSearch: { enabled: true, clusters: [] } } }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
const picker = vi.hoisted(() => ({ change: (_: string) => {} }))
vi.mock('@/components/ui/Select', () => ({ default: (p: { testId?: string; onChange: (v: string) => void }) => { if (p.testId === 'logsearch-range') picker.change = p.onChange; return null } }))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  return { ...real, api: { ...real.api, searchLogs: async () => ({ lines: [], truncated: false, bytes: 0 }) } }
})

import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { LogSearchView } from './LogSearchView'

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('LogSearchView range', () => {
  it('keeps the range of the search on screen when another is picked and not searched', async () => {
    mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, createElement(LogSearchView, { namespace: 'ns' }))))
    await mounted.settle()
    const summary = () => mounted!.find('logsearch-summary')?.textContent ?? ''
    expect(summary()).toContain('from the last 1 h')
    await act(async () => picker.change('1440'))
    expect(summary()).toContain('from the last 1 h')
    expect(summary()).not.toContain('24 h')
  })
})
