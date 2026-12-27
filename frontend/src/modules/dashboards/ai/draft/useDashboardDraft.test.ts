import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const h = vi.hoisted(() => {
  const listeners = new Set<(s: unknown) => void>()
  const manager = {
    state: {} as Record<string, unknown>,
    getState: () => manager.state,
    subscribe: (l: (s: unknown) => void) => { listeners.add(l); l(manager.state); return () => listeners.delete(l) },
    startSessionChat: vi.fn(async (..._a: unknown[]): Promise<'refused' | undefined> => undefined),
    stop: vi.fn(async () => undefined),
    reset: vi.fn(),
    emit: (patch: Record<string, unknown>) => { manager.state = { ...manager.state, ...patch }; for (const l of listeners) l(manager.state) },
  }
  return {
    manager,
    createSession: vi.fn(async () => ({ id: 's1' })),
    deleteSession: vi.fn(async (..._a: unknown[]) => undefined),
    getSession: vi.fn(async () => ({ messages: [{ role: 'user' }, { role: 'assistant', usage: { prompt_tokens: 12345, completion_tokens: 1234, model_calls: 6, model: 'm1' } }] })),
    getToolApproval: vi.fn(),
    rejectToolCall: vi.fn(async (..._a: unknown[]) => ({})),
    approveToolCall: vi.fn(),
    libraryGet: vi.fn(),
  }
})

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/services/dashboardDraftStreamManager', () => ({ dashboardDraftStreamManager: h.manager }))
vi.mock('@/services/api', () => ({ api: { createSession: h.createSession, deleteSession: h.deleteSession, getSession: h.getSession } }))
vi.mock('@/services/api/client', () => ({ client: { get: h.libraryGet } }))
vi.mock('@/services/api/ai', () => ({ aiApi: { getToolApproval: h.getToolApproval, rejectToolCall: h.rejectToolCall, approveToolCall: h.approveToolCall } }))

import { setCurrentClusterRef } from '@/services/clusterRef'
import { useDashboardDraft } from './useDashboardDraft'

const tick = () => new Promise((r) => setTimeout(r, 0))
const ID = '00000000-e2e-draft-0001'
const approval = {
  id: ID, tool: 'dashboards_create', status: 'pending', cluster: 'c1', created_at: '2026-12-13T00:00:00Z',
  args: { dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { name: 'n', title: 'N', scope: { cluster: '' } }, spec: { time: { from: 'now-6h', to: 'now' }, panels: { a: {} }, layout: { items: [] } } } },
}
const callWithCard = { function: 'dashboards_create', approval_id: ID, approval_status: 'pending', plan: { panels: [{ id: 'a', title: 'A', kind: 'stat', queries: [] }] } }
const hook = () => fakeRender(() => useDashboardDraft())

beforeEach(() => {
  fakeUnmount()
  h.manager.state = { status: 'idle', isStreaming: false, sessionId: null, content: '', toolCalls: [], queued: false, error: null }
  h.manager.startSessionChat.mockReset().mockResolvedValue(undefined)
  h.manager.stop.mockClear()
  h.manager.reset.mockClear()
  h.createSession.mockClear()
  h.deleteSession.mockClear()
  setCurrentClusterRef('c1')
  h.getSession.mockClear()
  h.getToolApproval.mockReset().mockResolvedValue(approval)
  h.rejectToolCall.mockClear()
  h.approveToolCall.mockClear()
  h.libraryGet.mockReset()
})

describe('the new-dashboard AI draft hook', () => {
  it('makes the session on the first press only', async () => {
    let d = hook()
    await d.start('one')
    await d.start('two')
    expect(h.createSession).toHaveBeenCalledTimes(1)
    expect(h.manager.startSessionChat.mock.calls.map((c) => c[0])).toEqual(['s1', 's1'])
    expect(h.manager.startSessionChat.mock.calls[1][1]).toBe('two')
    d = hook()
    expect(d.sessionId).toBe('s1')
  })

  it.each([
    ['another cluster was selected', () => setCurrentClusterRef('c2')],
    ['the screen went', () => fakeUnmount()],
  ])('sends no request once %s while the conversation was made, and removes it', async (_name, leave) => {
    h.createSession.mockImplementationOnce(async () => {
      leave()
      return { id: 'made' }
    })
    await hook().start('nodes')
    expect(h.manager.startSessionChat).not.toHaveBeenCalled()
    expect(h.deleteSession.mock.calls).toEqual([['made']])
  })

  it('reads the waiting card once, as soon as it comes', async () => {
    const d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'streaming', isStreaming: true, toolCalls: [callWithCard] })
    hook()
    await tick()
    hook()
    expect(h.getToolApproval).toHaveBeenCalledTimes(1)
    expect(h.getToolApproval).toHaveBeenCalledWith(ID)
    expect(hook().card?.id).toBe(ID)
  })

  it.each([
    ['the definition read as the person', () => h.libraryGet.mockResolvedValue({ data: { id: 'lib1', name: 'env', version: 2, uses: 1, variable: { name: 'env', kind: 'custom', options: [{ text: 'prod', value: 'prod' }] } } }),
      { name: 'env', kind: 'custom', options: [{ text: 'prod', value: 'prod' }], libraryVariable: { id: 'lib1', name: 'env', version: 2, uses: 1 } }],
    ['missing where it cannot be read', () => h.libraryGet.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 404 } })),
      { name: 'env', kind: 'custom', libraryVariable: { id: 'lib1', missing: true } }],
  ])('a linked variable of the card comes with %s', async (_name, serve, want) => {
    serve()
    const dashboard = approval.args.dashboard
    h.getToolApproval.mockResolvedValue({ ...approval, args: { dashboard: { ...dashboard, spec: { ...dashboard.spec, variables: [{ name: 'env', kind: 'custom', libraryVariable: { id: 'lib1' } }] } } } })
    const d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'streaming', isStreaming: true, toolCalls: [callWithCard] })
    hook(); await tick()
    expect(h.libraryGet).toHaveBeenCalledWith('/dashboards/library-variables/lib1')
    expect(hook().card?.envelope.dashboard.spec.variables).toEqual([want])
  })

  it('rejects the card, hands the document over and never approves', async () => {
    let d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', content: 'Made it.', toolCalls: [callWithCard] })
    hook(); await tick(); d = hook()
    const onUse = vi.fn()
    await d.use(onUse)
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
    expect(h.rejectToolCall).toHaveBeenCalledWith(ID, 'dashboards.ai.draft.rejectReason')
    expect(onUse).toHaveBeenCalledTimes(1)
    expect(onUse.mock.calls[0][1]).toBe(ID)
    expect((onUse.mock.calls[0][0] as { dashboard: { spec: { panels: object } } }).dashboard.spec.panels).toHaveProperty('a')
    expect(h.approveToolCall).not.toHaveBeenCalled()
  })

  it('still hands the document over when the card already ended (409)', async () => {
    let d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callWithCard] })
    hook(); await tick(); d = hook()
    h.rejectToolCall.mockRejectedValueOnce(Object.assign(new Error('conflict'), { response: { status: 409 } }))
    const onUse = vi.fn()
    await d.use(onUse)
    expect(onUse).toHaveBeenCalledTimes(1)
  })

  it('reads the usage of the last answer once the turn ends', async () => {
    const d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [] })
    hook(); await tick()
    expect(h.getSession).toHaveBeenCalledTimes(1)
    expect(hook().usage).toMatchObject({ prompt_tokens: 12345, completion_tokens: 1234, model: 'm1' })
  })

  it('keeps the error when the server refused the request', async () => {
    h.manager.startSessionChat.mockImplementation(async () => {
      h.manager.emit({ status: 'error', error: 'permission required: ai.tool.dashboards_create' })
      return 'refused'
    })
    const d = hook()
    await d.start('nodes')
    const next = hook()
    expect(next.phase).toBe('failed')
    expect(next.error).toBe('permission required: ai.tool.dashboards_create')
  })

  it('stops the turn when the screen goes away', () => {
    hook()
    fakeUnmount()
    expect(h.manager.stop).toHaveBeenCalledTimes(1)
  })

  it('two presses of Put into the editor make one step', async () => {
    let d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callWithCard] })
    hook(); await tick(); d = hook()
    const onUse = vi.fn()
    await Promise.all([d.use(onUse), d.use(onUse)])
    expect(onUse).toHaveBeenCalledTimes(1)
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
  })

  it('the table shows the plan of the card the document comes from, not a later create call', async () => {
    let d = hook()
    await d.start('nodes')
    const failedCheck = { function: 'dashboards_create', plan: { panels: [{ id: 'b', title: 'B', kind: 'stat', queries: [] }] } }
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callWithCard, failedCheck] })
    hook(); await tick(); d = hook()
    expect(JSON.stringify(d.plan)).toContain('"A"')
    expect(JSON.stringify(d.plan)).not.toContain('"B"')
    expect(d.card?.id).toBe(ID)
  })

  it('a failed card read says so, asks again only on the button, and shows no card of another id', async () => {
    h.getToolApproval.mockReset().mockRejectedValueOnce(new Error('network')).mockResolvedValue(approval)
    let d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callWithCard] })
    hook(); await tick(); d = hook()
    expect(h.getToolApproval).toHaveBeenCalledTimes(1)
    expect(d.card).toBeNull()
    expect(d.cardReadFailed).toBe(true)
    hook(); await tick()
    expect(h.getToolApproval).toHaveBeenCalledTimes(1)
    d.reread()
    hook(); await tick(); d = hook()
    expect(h.getToolApproval).toHaveBeenCalledTimes(2)
    expect(d.card?.id).toBe(ID)
    expect(d.cardReadFailed).toBe(false)
    h.manager.emit({ toolCalls: [{ ...callWithCard, approval_id: 'other-id' }] })
    expect(hook().card).toBeNull()
  })

  const ID_B = '00000000-e2e-draft-0002'
  const callB = { ...callWithCard, approval_id: ID_B }
  const withB = () => h.getToolApproval.mockImplementation(async (id: unknown) => ({ ...approval, id }))
  const shownCard = async () => {
    let d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callWithCard] })
    hook(); await tick(); d = hook()
    return d
  }

  it('making it again leaves the card of the turn before waiting until a new card comes', async () => {
    let d = await shownCard()
    await d.start('drop the memory panel')
    expect(h.rejectToolCall).not.toHaveBeenCalled()
    expect(h.manager.startSessionChat).toHaveBeenCalledTimes(2)
    d = hook()
    expect(d.card?.id).toBe(ID)
    expect(h.approveToolCall).not.toHaveBeenCalled()
  })

  it('a new card rejects the one it replaces, once, with the replaced reason', async () => {
    withB()
    let d = await shownCard()
    await d.start('again')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callB] })
    hook(); await tick(); d = hook(); hook()
    expect(d.card?.id).toBe(ID_B)
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
    expect(h.rejectToolCall).toHaveBeenCalledWith(ID, 'dashboards.ai.draft.replacedReason')
  })

  it('two quick presses keep the first card and reject it once', async () => {
    withB()
    let d = await shownCard()
    await Promise.all([d.start('one'), d.start('two')])
    expect(h.rejectToolCall).not.toHaveBeenCalled()
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callB] })
    hook(); await tick(); d = hook(); hook(); hook()
    expect(d.card?.id).toBe(ID_B)
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
  })

  it('a card read that comes back after the turn moved on is not shown and is rejected once as replaced', async () => {
    let late: (v: unknown) => void = () => undefined
    let d = await shownCard()
    h.getToolApproval.mockImplementationOnce(() => new Promise((r) => { late = r }))
    await d.start('again')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callB] })
    hook()
    h.manager.emit({ toolCalls: [] })
    hook()
    late({ ...approval, id: ID_B })
    await tick()
    d = hook()
    expect(d.card?.id).toBe(ID)
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
    expect(h.rejectToolCall).toHaveBeenCalledWith(ID_B, 'dashboards.ai.draft.replacedReason')
  })

  it('a card that came before the held one was replaced leaves the held one rejected', async () => {
    withB()
    let d = await shownCard()
    await d.start('again')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callB] })
    hook(); await tick()
    // the press lands after B is drawn and before the replacing effect has run
    d = hook()
    await d.start('and again')
    expect(h.rejectToolCall.mock.calls.filter((c) => c[0] === ID)).toHaveLength(1)
  })

  it('discarding twice rejects the card once', async () => {
    const d = await shownCard()
    await Promise.all([d.discard(), d.discard()])
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
  })

  it('a failed read of the new card can be read again while the earlier card shows', async () => {
    let d = await shownCard()
    await d.start('again')
    h.getToolApproval.mockReset().mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ...approval, id: ID_B })
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callB] })
    hook(); await tick(); d = hook()
    expect(d.card?.id).toBe(ID)
    expect(d.cardReadFailed).toBe(true)
    d.reread()
    hook(); await tick(); d = hook()
    expect(d.card?.id).toBe(ID_B)
  })

  it('a kept card keeps its own plan, so the table is the document Put into the editor hands over', async () => {
    let d = await shownCard()
    await d.start('again')
    const failedCheck = { function: 'dashboards_create', plan: { panels: [{ id: 'b', title: 'B', kind: 'stat', queries: [{ refId: 'A', store: 'prometheus', expr: 'x', check: 'empty', series: 0 }] }] } }
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [failedCheck] })
    hook(); await tick(); d = hook()
    expect(d.kept).toBe(true)
    expect(JSON.stringify(d.plan)).toContain('"A"')
    expect(JSON.stringify(d.plan)).not.toContain('"B"')
    expect(JSON.stringify(d.turnPlan)).toContain('"B"')
    const onUse = vi.fn()
    await d.use(onUse)
    expect(onUse.mock.calls[0][1]).toBe(ID)
  })

  it('with no new card the card of the turn before stays and Put into the editor hands it over', async () => {
    let d = await shownCard()
    await d.start('again')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [] })
    hook(); await tick(); d = hook()
    expect(d.card?.id).toBe(ID)
    const onUse = vi.fn()
    await d.use(onUse)
    expect(onUse).toHaveBeenCalledTimes(1)
    expect(onUse.mock.calls[0][1]).toBe(ID)
    expect(h.rejectToolCall).toHaveBeenCalledWith(ID, 'dashboards.ai.draft.rejectReason')
  })

  it('discard starts the next request in a new session', async () => {
    const d = await shownCard()
    await d.discard()
    expect(hook().sessionId).toBeNull()
    await hook().start('next')
    expect(h.createSession).toHaveBeenCalledTimes(2)
  })

  it('says a refusal in words and keeps the server text for the details only', async () => {
    h.manager.startSessionChat.mockImplementation(async () => {
      h.manager.emit({ status: 'error', error: 'HTTP 409: AI_WRITE_APPROVAL is off: a draft would be saved', errorArgs: { status: 409, detail: 'AI_WRITE_APPROVAL is off: a draft would be saved' } })
      return 'refused'
    })
    await hook().start('nodes')
    const next = hook()
    expect(next.error).toBe('dashboards.ai.draft.refused.409')
    expect(next.error).not.toContain('AI_WRITE_APPROVAL is off')
    expect(next.errorDetail).toContain('AI_WRITE_APPROVAL is off')
  })

  it('a gone session says so and the next press makes a new one', async () => {
    h.manager.startSessionChat.mockImplementationOnce(async () => {
      h.manager.emit({ status: 'error', error: 'HTTP 404: Session not found', errorArgs: { status: 404, detail: 'Session not found' } })
      return 'refused'
    })
    await hook().start('nodes')
    const next = hook()
    expect(next.error).toBe('dashboards.ai.draft.refused.sessionGone')
    expect(next.sessionId).toBeNull()
    await next.start('again')
    expect(h.createSession).toHaveBeenCalledTimes(2)
  })

  it('a 503 that is not the audit store says to try again', async () => {
    h.manager.startSessionChat.mockImplementation(async () => {
      h.manager.emit({ status: 'error', error: 'HTTP 503: stopping', errorArgs: { status: 503, detail: 'stopping' } })
      return 'refused'
    })
    await hook().start('nodes')
    expect(hook().error).toBe('dashboards.ai.draft.refused.wait')
  })

  it('a status with no words of its own shows the server text', async () => {
    h.manager.startSessionChat.mockImplementation(async () => {
      h.manager.emit({ status: 'error', error: 'HTTP 500: boom', errorArgs: { status: 500 } })
      return 'refused'
    })
    await hook().start('nodes')
    const next = hook()
    expect(next.error).toBe('HTTP 500: boom')
    expect(next.errorDetail).toBe('')
  })

  it('discard rejects the waiting card and clears', async () => {
    let d = hook()
    await d.start('nodes')
    h.manager.emit({ status: 'completed', isStreaming: false, sessionId: 's1', toolCalls: [callWithCard] })
    hook(); await tick(); d = hook()
    await d.discard()
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
    expect(h.manager.reset).toHaveBeenCalled()
    expect(h.approveToolCall).not.toHaveBeenCalled()
  })
})

describe('a change of a document the screen holds', () => {
  const panels = (ids: string[], title = 'Mine') => ({ apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { name: 'n', title, scope: { cluster: 'c1' } }, spec: { time: { from: 'now-6h', to: 'now' }, panels: Object.fromEntries(ids.map((i) => [i, {}])), layout: { items: [] } } }) as never
  const bodies = () => h.manager.startSessionChat.mock.calls.map((c) => c[2])
  const end = async (patch: Record<string, unknown>) => {
    h.manager.emit({ sessionId: 's1', content: '', ...patch })
    hook(); await tick(); return hook()
  }

  it('sends no base for an editor with no panels, and the editor document for one that has them', async () => {
    await hook().start('nodes', panels([]))
    await hook().start('drop b', panels(['a', 'b']))
    expect(h.manager.startSessionChat.mock.calls[0]).toEqual(['s1', 'nodes'])
    expect(bodies()[1]).toEqual({ base: { document: panels(['a', 'b']), from: 'editor' } })
  })

  it('sends the waiting card as written, not the editor, and keeps where the chain began', async () => {
    const dashboard = approval.args.dashboard
    const written = { ...dashboard, spec: { ...dashboard.spec, variables: [{ name: 'env', kind: 'custom', libraryVariable: { id: 'lib1' } }] } }
    h.getToolApproval.mockResolvedValue({ ...approval, args: { dashboard: written } })
    h.libraryGet.mockRejectedValue(new Error('x'))
    const editor = panels(['mine'])
    await hook().start('add one', editor)
    const d = await end({ status: 'completed', isStreaming: false, toolCalls: [callWithCard] })
    expect(d.card?.origin).toBe(editor)
    await d.start('and drop it', panels(['mine', 'typed']))
    expect(bodies()[1]).toEqual({ base: { document: written, from: 'card' } })
    const next = { ...approval, id: 'second', args: { dashboard: written } }
    h.getToolApproval.mockResolvedValue(next)
    const after = await end({ status: 'completed', isStreaming: false, toolCalls: [{ ...callWithCard, approval_id: 'second' }] })
    expect(after.card?.id).toBe('second')
    expect(after.card?.since).toBe(editor)
    expect(after.card?.origin).toBe(editor)
  })

  it('sends the editor document without an imported dashboard\'s source', async () => {
    await hook().start('drop b', { ...(panels(['a', 'b']) as object), source: { raw: 'x'.repeat(70_000) } } as never)
    expect(bodies()[0]).toEqual({ base: { document: panels(['a', 'b']), from: 'editor' } })
  })

  it('sends no base while a card that came is not read: the server holds it', async () => {
    h.getToolApproval.mockRejectedValue(new Error('x'))
    await hook().start('add one', panels(['a']))
    const d = await end({ status: 'completed', isStreaming: false, toolCalls: [callWithCard] })
    await d.start('drop a', panels(['a']))
    expect(h.manager.startSessionChat.mock.calls[1]).toEqual(['s1', 'drop a'])
  })

  it('sends nothing for a document past the limit, and says so', async () => {
    await hook().start('rename', panels(['a'], 'x'.repeat(60_000)))
    expect(hook().tooBig).toBe(true)
    expect(hook().phase).toBe('idle')
    expect(h.createSession).not.toHaveBeenCalled()
    expect(h.manager.startSessionChat).not.toHaveBeenCalled()
  })

  it('names an older server for a 422 of a request with a base, and sends it once', async () => {
    h.manager.startSessionChat.mockImplementation(async () => {
      h.manager.state = { ...h.manager.state, errorArgs: { status: 422 }, error: 'Unprocessable' }
      return 'refused'
    })
    await hook().start('drop b', panels(['a', 'b']))
    expect(hook().error).toBe('dashboards.ai.draft.refused.oldServer')
    expect(h.manager.startSessionChat).toHaveBeenCalledTimes(1)
  })

  it('leaves the card waiting and the editor alone when the person says no', async () => {
    await hook().start('add one', panels(['a']))
    const d = await end({ status: 'completed', isStreaming: false, toolCalls: [callWithCard] })
    const onUse = vi.fn()
    await d.use(onUse, async () => false)
    expect(onUse).not.toHaveBeenCalled()
    expect(h.rejectToolCall).not.toHaveBeenCalled()
    expect(hook().card?.id).toBe(ID)
    await hook().use(onUse, async () => true)
    expect(onUse).toHaveBeenCalledWith(expect.anything(), ID, expect.objectContaining({ id: ID }))
    expect(h.rejectToolCall).toHaveBeenCalledTimes(1)
  })
})

describe('values the AI was given only hidden', () => {
  const end = async (toolCalls: unknown[]) => {
    h.manager.emit({ sessionId: 's1', content: '', status: 'completed', isStreaming: false, toolCalls })
    hook(); await tick(); return hook()
  }

  it('the places of a refused last call are given, and none once a later call made a card', async () => {
    await hook().start('change the link')
    const refused = { function: 'dashboards_create', result: JSON.stringify({ status: 'invalid', error: 'hidden_value', problems: [{ path: 'panels/m/links/0/url' }] }) }
    expect((await end([refused])).hiddenRefused).toEqual(['panels/m/links/0/url'])
    expect((await end([refused, callWithCard])).hiddenRefused).toEqual([])
  })

  it('what a draft dropped stays said after a further change of it', async () => {
    await hook().start('one')
    const first = { ...callWithCard, plan: { ...callWithCard.plan, hidden_gone: ['Notes'] } }
    const d = await end([first])
    expect(d.hiddenGone).toEqual(['Notes'])
    await d.start('two')
    h.getToolApproval.mockResolvedValue({ ...approval, id: 'second' })
    const after = await end([{ ...callWithCard, approval_id: 'second', plan: { ...callWithCard.plan, hidden_gone: ['M'] } }])
    expect(after.card?.id).toBe('second')
    expect(after.hiddenGone).toEqual(['Notes', 'M'])
  })

  it('counts another panel of the same title the next card names alone', async () => {
    await hook().start('one')
    const had = (id: string) => ({ ...callWithCard.plan, hidden_gone: ['CPU'], hidden_had: [{ of: ['panel', id], name: 'CPU', had: 1 }] })
    const d = await end([{ ...callWithCard, plan: had('a') }])
    await d.start('two')
    h.getToolApproval.mockResolvedValue({ ...approval, id: 'second' })
    const after = await end([{ ...callWithCard, approval_id: 'second', plan: had('b') }])
    expect(after.hiddenGone).toEqual(['CPU', 'CPU'])
    await after.start('three')
    h.getToolApproval.mockResolvedValue({ ...approval, id: 'third' })
    const again = await end([{ ...callWithCard, approval_id: 'third', plan: had('a') }])
    expect(again.hiddenGone).toEqual(['CPU', 'CPU'])
  })

  it('counts two panels of one title as two, also across a further change', async () => {
    await hook().start('one')
    const d = await end([{ ...callWithCard, plan: { ...callWithCard.plan, hidden_gone: ['CPU', 'CPU'] } }])
    expect(d.hiddenGone).toEqual(['CPU', 'CPU'])
    await d.start('two')
    h.getToolApproval.mockResolvedValue({ ...approval, id: 'second' })
    const after = await end([{ ...callWithCard, approval_id: 'second', plan: { ...callWithCard.plan, hidden_gone: ['CPU', 'CPU', 'CPU'] } }])
    expect(after.hiddenGone).toEqual(['CPU', 'CPU', 'CPU'])
  })
})
