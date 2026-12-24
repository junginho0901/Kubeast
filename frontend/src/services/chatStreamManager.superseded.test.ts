import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatStreamManager } from './chatStreamManager'
import { APPROVALS_ENDED_EVENT } from './approvalEvents'

// A dashboards builder's new card replaces the older waiting card of the same chat (ai-service's approvals_superseded
// event): the call of the older card in this answer reads as expired, and the cards on screen are told to read their
// approval again.

async function live(events: unknown[]) {
  const body = [...events, '[DONE]'].map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  const told = vi.fn()
  vi.stubGlobal('dispatchEvent', told)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
  const manager = new ChatStreamManager({ bodyJson: true })
  await manager.startSessionChat('s1', 'a dashboard of the web service, then with a p99 panel')
  await vi.runAllTimersAsync()
  return { state: manager.getState(), told }
}

describe('a card a newer builder card replaced, on the stream', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reads as expired on its call, and the cards are told its id', async () => {
    const { state, told } = await live([
      { function: 'dashboards_create', args: { dashboard: {} }, call_id: 0 },
      { approval_required: 'ap1', function: 'dashboards_create', args: {}, cluster: 'c1', expires_at: '2026-12-04T10:00:00Z' },
      { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 0 },
      { function: 'dashboards_create', args: { dashboard: {} }, call_id: 1 },
      { approval_required: 'ap2', function: 'dashboards_create', args: {}, cluster: 'c1', expires_at: '2026-12-04T10:00:00Z' },
      { approvals_superseded: ['ap1'] },
      { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 1 },
      { content: 'The new plan waits for your approval.' },
    ])
    expect(state.toolCalls.map((tc) => [tc.approval_id, tc.approval_status])).toEqual([['ap1', 'expired'], ['ap2', 'pending']])
    const events = told.mock.calls.map(([e]) => e as CustomEvent).filter((e) => e.type === APPROVALS_ENDED_EVENT)
    expect(events.map((e) => e.detail)).toEqual([['ap1']])
  })

  it('tells the cards of an id from an earlier answer, which this answer holds no call of', async () => {
    const { state, told } = await live([
      { function: 'dashboards_create', args: { dashboard: {} }, call_id: 0 },
      { approval_required: 'ap3', function: 'dashboards_create', args: {}, cluster: 'c1', expires_at: '2026-12-04T10:00:00Z' },
      { approvals_superseded: ['ap1', 'ap2'] },
      { function_result: 'dashboards_create', result: '{"status":"pending_approval"}', is_json: true, call_id: 0 },
    ])
    expect(state.toolCalls.map((tc) => tc.approval_status)).toEqual(['pending'])
    const events = told.mock.calls.map(([e]) => e as CustomEvent).filter((e) => e.type === APPROVALS_ENDED_EVENT)
    expect(events.map((e) => e.detail)).toEqual([['ap1', 'ap2']])
  })
})
