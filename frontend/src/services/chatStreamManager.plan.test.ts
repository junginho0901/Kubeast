import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatStreamManager } from './chatStreamManager'

// The plan of a dashboards builder's write travels on the call's result event (ai-service streaming._call_tool) and the
// call keeps it beside its approval, as the saved message keeps it: the card, or the call when no card was made, shows it.

const PLAN = { tool: 'dashboards_create', title: 'Web', name: 'web', cluster: 'c2', time: { from: 'now-6h', to: 'now' }, variables: [], panels: [], schema: [], problems: 0, checked: { panels: 0, queries: 0 } }

async function live(events: unknown[]) {
  const body = [...events, '[DONE]'].map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
  const manager = new ChatStreamManager({ bodyJson: true })
  await manager.startSessionChat('s1', 'a dashboard of the web service')
  await vi.runAllTimersAsync()
  return manager.getState()
}

describe('a dashboards builder write on the stream', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps the plan on the call beside its card', async () => {
    const state = await live([
      { function: 'dashboards_create', args: { dashboard: {} }, call_id: 0 },
      { approval_required: 'ap1', function: 'dashboards_create', args: {}, cluster: 'c2', expires_at: '2026-12-04T10:00:00Z' },
      { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 0, plan: PLAN },
      { content: 'It waits for your approval.' },
    ])
    expect(state.toolCalls).toHaveLength(1)
    expect(state.toolCalls[0]).toMatchObject({ function: 'dashboards_create', approval_id: 'ap1', approval_status: 'pending', cluster: 'c2', plan: PLAN })
  })

  it('keeps the plan of a call the check kept from a card, and adds none to another call', async () => {
    const held = { ...PLAN, problems: 2 }
    const state = await live([
      { function: 'prometheus_metrics', args: {}, call_id: 0 },
      { function_result: 'prometheus_metrics', result: '[]', is_json: true, call_id: 0 },
      { function: 'dashboards_create', args: { dashboard: {} }, call_id: 1 },
      { function_result: 'dashboards_create', result: '{"status":"invalid"}', is_json: true, call_id: 1, plan: held },
    ])
    expect('plan' in state.toolCalls[0]).toBe(false)
    expect(state.toolCalls[1].plan).toEqual(held)
    expect(state.toolCalls[1].approval_id).toBeUndefined()
  })
})
