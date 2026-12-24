import { mount, type FakeNode } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Node window, drawn with its real parts: Drain pressed and confirmed while the drain's status read fails on every try.
// The banner says the failure after each of at least three reads (asked once a second), and the floating chat is told the
// same as `status_read_error` (the drain did not fail, its status could not be read), beside the state.

const ai = vi.hoisted(() => ({ layers: [] as any[], reads: 0 }))
// the English words as the screens write them (the fake document has no <html> for the i18n setup to mark)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => String(o?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(o?.[k] ?? '')),
    i18n: { language: 'en' },
  }),
}))
vi.mock('@/utils/focusables', async (o) => ({ ...(await o() as any), firstFocus: () => ({ focus() {} }), keepTabIn: () => {}, markDialog: () => {} }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: any) => { if (s) ai.layers.push(s) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/services/useKubeWatchList', async (o) => ({ ...(await o() as any), useKubeWatchList: () => undefined }))
vi.mock('@/components/resource-detail/useDrawerFollowsObject', () => ({ useDrawerFollowsObject: () => {} }))
vi.mock('@/components/resource-detail/useDrawerFollowsEvents', async (o) => ({ ...(await o() as any), useDrawerFollowsEvents: () => {} }))
vi.mock('@/services/api', async (o) => {
  const actual = await o() as any
  const answer = <T,>(v: T) => async () => v
  return {
    ...actual,
    api: {
      ...actual.api,
      describeNode: answer({ name: 'n1', conditions: [], addresses: [], system_info: {} }),
      getNodeMetrics: answer([]),
      getNodePods: answer([]),
      getNodeEvents: answer([]),
      drainNode: answer({ drain_id: 'd1' }),
      getNodeDrainStatus: async () => { ai.reads += 1; throw Object.assign(new Error('HTTP 502'), { response: { status: 502, data: { detail: 'said 502' } } }) },
    },
  }
})

import { PageContextProvider } from '@/components/PageContextProvider'
import NodeInfo from '@/components/resource-detail/NodeInfo'

beforeEach(() => { vi.useFakeTimers(); ai.layers = []; ai.reads = 0 })
afterEach(() => { vi.useRealTimers() })

const tick = (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const drainLayerNow = () => ai.layers.filter((l) => l.source === 'NodeInfo').pop()?.data.drain

describe('NodeInfo: a drain whose status read fails', () => {
  it('is said in the drain status after each failed try and told to the chat as status_read_error', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    const m = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, createElement(NodeInfo as any, { name: 'n1' })))))
    await tick(10)
    const drainButtons = (): FakeNode[] => m.findAll((n) => n.nodeName === 'BUTTON' && n.textContent === 'Drain')
    await m.click(drainButtons()[0])
    // the confirm window: an alert named by the question and the warning, opening on Cancel
    const win = m.findAll((n) => m.props(n).role === 'alertdialog')[0]
    const ids = String(m.props(win)['aria-describedby']).split(' ')
    expect(ids.map((id) => m.findAll((n) => m.props(n).id === id)[0].textContent)).toEqual(['Drain node n1?', 'Draining will evict pods from this node. Be sure you understand the impact before continuing.'])
    expect(m.findAll((n) => m.props(n)['data-initial-focus'] !== undefined).map((n) => n.textContent)).toEqual(['Cancel'])
    const confirm = drainButtons().find((b) => String(m.props(b).className).includes('btn-danger'))!
    expect(confirm).toBeTruthy()
    await m.click(confirm)
    const said: string[] = []
    for (let i = 0; i < 4; i++) {
      await tick()
      said.push(m.find('node-drain-status')?.textContent ?? '')
    }
    expect(ai.reads).toBeGreaterThanOrEqual(3)
    expect(said.every((s) => s.includes('said 502'))).toBe(true)
    expect(drainLayerNow()).toEqual({ state: 'draining', status_read_error: 'said 502' })
    await m.unmount()
  })
})
