import { afterEach, describe, expect, it, vi } from 'vitest'

// The line under the log search says the range of the search on screen, not the one picked since.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, d?: string, o?: Record<string, unknown>) => String(d ?? _).replace(/\{\{(\w+)\}\}/g, (__, k) => String(o?.[k])) }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { logSearch: { enabled: true, clusters: [], logql: true } } }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
const picker = vi.hoisted(() => ({ change: (_: string) => {} }))
vi.mock('@/components/ui/Select', () => ({ default: (p: { testId?: string; onChange: (v: string) => void }) => { if (p.testId === 'logsearch-range') picker.change = p.onChange; return null } }))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  return { ...real, api: { ...real.api, searchLogs: async () => ({ lines: [], truncated: false, bytes: 0 }), queryLogQL: async () => ({ lines: [], truncated: false, bytes: 0 }) } }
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

describe('LogSearchView with nothing found', () => {
  const draw = async () => {
    mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, createElement(LogSearchView, { namespace: 'ns' }))))
    await mounted.settle()
    return mounted
  }

  it('says there are no lines in the range only for a search of no words', async () => {
    const m = await draw()
    expect(m.find('logsearch-empty')?.textContent).toBe('No lines in this range.')
    await m.change(m.find('logsearch-text')!, 'timeout')
    const form = m.findAll((n) => n.nodeName === 'FORM')[0]
    await act(async () => { (m.props(form) as { onSubmit: (e: unknown) => void }).onSubmit({ preventDefault() {} }) })
    await m.settle()
    expect(m.find('logsearch-empty')?.textContent).toBe('No line matches this search in this range.')
  })

  it('says the same of a written query, which may filter the lines out', async () => {
    const m = await draw()
    await m.click(m.find('logsearch-logql')!)
    await m.change(m.find('logsearch-logql-query')!, '{} |= "x"')
    const form = m.findAll((n) => n.nodeName === 'FORM')[0]
    await act(async () => { (m.props(form) as { onSubmit: (e: unknown) => void }).onSubmit({ preventDefault() {} }) })
    await m.settle()
    expect(m.find('logsearch-empty')?.textContent).toBe('No line matches this search in this range.')
  })

  it.each(['{}', '*', ''])('says there are no lines in the range of a written query that keeps every line: %s', async (written) => {
    const m = await draw()
    await m.click(m.find('logsearch-logql')!)
    await m.change(m.find('logsearch-logql-query')!, written)
    const form = m.findAll((n) => n.nodeName === 'FORM')[0]
    await act(async () => { (m.props(form) as { onSubmit: (e: unknown) => void }).onSubmit({ preventDefault() {} }) })
    await m.settle()
    expect(m.find('logsearch-empty')?.textContent).toBe('No lines in this range.')
  })
})
