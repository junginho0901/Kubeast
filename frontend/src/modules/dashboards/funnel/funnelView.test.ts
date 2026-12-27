import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The funnel as it draws and what it reads: nothing until Run, then one trace search with its limits.

const state = vi.hoisted(() => ({ search: vi.fn(), namespaces: null as string[] | null }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { namespaces?: string }) => (o?.namespaces ? `${key} ${o.namespaces}` : key) }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ namespacesOn: () => state.namespaces }) }))
vi.mock('../api', () => ({ traceApi: { search: state.search } }))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../renderTest'
import TraceFunnel from './TraceFunnel'
import { holdPerson, personStorage } from '@/services/personStorage'

let mounted: Mounted | null = null
beforeEach(() => {
  state.namespaces = null
  const kept = new Map<string, string>()
  Object.assign(window, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) }, removeItem: (k: string) => { kept.delete(k) } } })
  holdPerson('p1')
  state.search.mockReset()
  state.search.mockResolvedValue({ traces: [{ traceId: 'abc123456', matched: 1, spans: [{ spanId: 's', name: 'op', start: '2026-01-01T00:00:00Z', durationMs: 1, attributes: { 'service.name': 'web' } }] }] })
})
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const run = async (client: QueryClient, first: string, range: [number, number] = [0, 1000], namespace?: string) => {
  const m = (mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(TraceFunnel, { cluster: 'c1', fromMs: range[0], toMs: range[1], namespace })))))
  await m.click(m.find('trace-funnel-toggle'))
  const fill = async (testId: string, i: number, value: string) => { await m.change(m.findAll((n) => n.attributes?.['data-testid'] === testId)[i], value) }
  await fill('trace-funnel-service', 0, first)
  await fill('trace-funnel-name', 0, 'op')
  await fill('trace-funnel-service', 1, 'db')
  await fill('trace-funnel-name', 1, 'q')
  const onSubmit = m.props(m.findAll((n) => n.nodeName === 'FORM')[0]).onSubmit as (e: { preventDefault: () => void }) => void
  const { act } = await import('react')
  await act(async () => { onSubmit({ preventDefault() {} }) })
  await m.settle()
  return m
}

describe('the trace funnel', () => {
  it('does not show the answer of other steps or another range after the screen is opened again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const reopen = async (first: string, range?: [number, number]) => {
      await mounted?.unmount()
      await run(client, first, range)
    }
    await reopen('web')
    await reopen('other')
    await reopen('other', [500, 1500])
    expect(state.search).toHaveBeenCalledTimes(3)
    expect(state.search.mock.calls[1][1]).toContain('"other"')
  })

  it.each([['a grant limited to namespaces', ['web'], undefined], ['a namespace filter', null, 'web']])('does not call an unseen step a drop under %s', async (_name, grant, namespace) => {
    state.namespaces = grant
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const m = await run(client, 'web', [0, 1000], namespace)
    expect(m.find('trace-funnel-limited')).not.toBeNull()
    expect(m.find('trace-funnel-example')).toBeNull()
    const second = m.findAll((n) => n.attributes?.['data-testid'] === 'trace-funnel-row')[1]
    expect(second.textContent).toContain('dashboards.funnel.unseen')
    expect(second.textContent).not.toContain('%')
  })

  it('names only the namespaces the server says it searched', async () => {
    state.namespaces = ['no-logs', 'web']
    state.search.mockResolvedValue({ traces: [], namespaces: ['web'] })
    const m = await run(new QueryClient({ defaultOptions: { queries: { retry: false } } }), 'web')
    expect(m.find('trace-funnel-limited')!.textContent).toBe('dashboards.funnel.limited web')
  })

  it('says nothing of namespaces to someone who sees them all', async () => {
    const m = await run(new QueryClient({ defaultOptions: { queries: { retry: false } } }), 'web')
    expect(m.find('trace-funnel-limited')).toBeNull()
    expect(m.find('trace-funnel-example')).not.toBeNull()
    expect(m.find('trace-funnel-basis')!.textContent).toContain('dashboards.funnel.range')
  })

  it('says the list of saved funnels is full', async () => {
    personStorage.setItem('kubeast.dashboards.traceFunnels', JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ cluster: 'c1', name: `f${i}`, steps: [] }))))
    const m = await run(new QueryClient(), 'web')
    await m.change(m.find('trace-funnel-save-name'), 'one more')
    await m.click(m.find('trace-funnel-save'))
    expect(m.find('trace-funnel-save-failed')!.textContent).toBe('dashboards.funnel.saveFull')
  })

  it('reads once on Run and shows the sample and the dropped example', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const m = (mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(TraceFunnel, { cluster: 'c1', fromMs: 0, toMs: 1000 })))))
    await m.click(m.find('trace-funnel-toggle'))
    const fill = async (testId: string, i: number, value: string) => { await m.change(m.findAll((n) => n.attributes?.['data-testid'] === testId)[i], value) }
    await fill('trace-funnel-service', 0, 'web')
    await fill('trace-funnel-name', 0, 'op')
    await fill('trace-funnel-service', 1, 'db')
    await fill('trace-funnel-name', 1, 'q')
    expect(state.search).not.toHaveBeenCalled()
    const form = m.findAll((n) => n.nodeName === 'FORM')[0]
    const onSubmit = m.props(form).onSubmit as (e: { preventDefault: () => void }) => void
    const { act } = await import('react')
    await act(async () => { onSubmit({ preventDefault() {} }) })
    await m.settle()
    expect(state.search).toHaveBeenCalledTimes(1)
    expect(state.search.mock.calls[0][2]).toMatchObject({ limit: 50, spss: 10 })
    expect(m.find('trace-funnel-basis')).not.toBeNull()
    expect(m.findAll((n) => n.attributes?.['data-testid'] === 'trace-funnel-row')).toHaveLength(2)
    expect(m.find('trace-funnel-example')).not.toBeNull()
  })
})

describe('the trace funnel of a chosen store', () => {
  it('searches that store and opens its example there', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(TraceFunnel, { cluster: 'c1', fromMs: 0, toMs: 1000, source: 'second' }))))
    const m = mounted
    await m.click(m.find('trace-funnel-toggle'))
    for (const [id, i, v] of [['trace-funnel-service', 0, 'web'], ['trace-funnel-name', 0, 'op'], ['trace-funnel-service', 1, 'db'], ['trace-funnel-name', 1, 'q']] as const) {
      await m.change(m.findAll((n) => n.attributes?.['data-testid'] === id)[i], v)
    }
    const onSubmit = m.props(m.findAll((n) => n.nodeName === 'FORM')[0]).onSubmit as (e: { preventDefault: () => void }) => void
    const { act } = await import('react')
    await act(async () => { onSubmit({ preventDefault() {} }) })
    await m.settle()
    expect(state.search.mock.calls[0][7]).toBe('second')
    expect(String(m.find('trace-funnel-example')!.attributes?.href)).toContain('traceSource=second')
  })
})
