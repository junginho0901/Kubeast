import { afterEach, describe, expect, it, vi } from 'vitest'
import { cardTarget, ChatStreamManager } from './chatStreamManager'

// A dashboards builder answer as ai-service streams it (streaming._call_tool): a dashboards_create the check kept from a
// card, then a dashboards_create of the fixed document whose check passed. The approval event comes before its call's
// result and names that call (call_id); an older server names only the tool.

const PLAN = { tool: 'dashboards_create', title: 'Web', name: 'web', cluster: 'c1', time: { from: 'now-6h', to: 'now' }, variables: [], panels: [], schema: [], problems: 0, checked: { panels: 0, queries: 0 } }
const HELD = { ...PLAN, title: 'Web with a typo', problems: 2 }
const PASSED = { ...PLAN, title: 'Web fixed', problems: 0 }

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

const card = (id: string, callId?: number) => ({
  approval_required: id, function: 'dashboards_create', args: { dashboard: { metadata: { title: 'Web fixed' } } }, cluster: 'c1', expires_at: '2026-12-04T10:00:00Z',
  ...(callId === undefined ? {} : { call_id: callId }),
})

const afterAHeldCall = (approval: object) => [
  { function: 'dashboards_create', args: { dashboard: { metadata: { title: 'Web with a typo' } } }, call_id: 0 },
  { function_result: 'dashboards_create', result: '{"status":"invalid"}', is_json: true, call_id: 0, plan: HELD },
  { function: 'dashboards_create', args: { dashboard: { metadata: { title: 'Web fixed' } } }, call_id: 1 },
  approval,
  { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 1, plan: PASSED },
  { content: 'It waits for your approval.' },
]

describe('the card of a dashboards builder write after a check that kept an earlier call from a card', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('goes on the call its call_id names, with that call plan', async () => {
    const state = await live(afterAHeldCall(card('ap1', 1)))
    expect(state.toolCalls).toHaveLength(2)
    expect(state.toolCalls[0].approval_id).toBeUndefined()
    expect(state.toolCalls[0].plan).toEqual(HELD)
    expect(state.toolCalls[1]).toMatchObject({ approval_id: 'ap1', approval_status: 'pending', plan: PASSED })
  })

  it('goes on the call still waiting for its result when the event names no call', async () => {
    const state = await live(afterAHeldCall(card('ap1')))
    expect(state.toolCalls[0].approval_id).toBeUndefined()
    expect(state.toolCalls[1]).toMatchObject({ approval_id: 'ap1', plan: PASSED })
  })

  it('puts two cards of calls made at once each on its own call, in any order', async () => {
    const state = await live([
      { function: 'dashboards_create', args: {}, call_id: 0 },
      { function: 'dashboards_create', args: {}, call_id: 1 },
      card('ap-second', 1),
      card('ap-first', 0),
      { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 1, plan: PASSED },
      { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 0, plan: PLAN },
    ])
    expect(state.toolCalls.map((tc) => [tc.call_id, tc.approval_id])).toEqual([[0, 'ap-first'], [1, 'ap-second']])
  })
})

describe('the call a card goes on', () => {
  const calls = [
    { function: 'dashboards_create', call_id: 0, result: '{"status":"invalid"}' },
    { function: 'dashboards_create', call_id: 1, result: '' },
    { function: 'k8s_scale', call_id: 2, result: '' },
  ]

  it('is the one of its call_id, else the first of the tool with no card and no result', () => {
    expect(cardTarget(calls, 'dashboards_create', 0)).toBe(0)
    expect(cardTarget(calls, 'dashboards_create', 1)).toBe(1)
    expect(cardTarget(calls, 'dashboards_create', undefined)).toBe(1)
    expect(cardTarget(calls, 'dashboards_create', 9)).toBe(1)
    expect(cardTarget([{ ...calls[1], approval_id: 'ap1' }], 'dashboards_create', undefined)).toBe(-1)
    expect(cardTarget(calls, 'k8s_scale', '2')).toBe(2)
  })
})
