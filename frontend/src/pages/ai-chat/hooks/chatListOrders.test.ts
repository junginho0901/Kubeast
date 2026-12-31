import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount, fakeHooks } from '@/testing/fakeHooks'
import type { Message } from '../types'

// The chat hooks together, in AIChatBody's order, over a scripted server and stream manager: what the list of the
// screen holds after the saved conversation, the stream and the clicks come in any order.
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
const w = vi.hoisted(() => ({
  cache: {} as Record<string, unknown>, refetch: [] as string[], state: null as any, client: null as any, subs: new Set<(s: any) => void>(), ends: [] as ((o: string) => void)[],
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: any) => { if (o.enabled && !(o.queryKey[1] in w.cache) && !w.refetch.includes(o.queryKey[1])) w.refetch.push(o.queryKey[1]); return { data: o.enabled ? w.cache[o.queryKey[1]] : undefined } },
  useQueryClient: () => w.client,
}))
const newClient = vi.hoisted(() => () => ({ getQueryData: (key: string[]) => w.cache[key[1]], invalidateQueries: () => {}, refetchQueries: (o: any) => { if (o.queryKey[0] === 'session') w.refetch.push(o.queryKey[1]) } }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/services/chatStreamManager', () => ({ chatStreamManager: {
  getState: () => w.state,
  subscribe: (f: any) => { w.subs.add(f); return () => w.subs.delete(f) },
  startSessionChat: (id: string, text: string, _body?: unknown, _before?: number, _onQuestion?: unknown, savedUpTo: number | null = null) => {
    set({ ...idle, status: 'streaming', isStreaming: true, sessionId: id, userMessage: text, savedUpTo })
    return new Promise((r) => w.ends.push(r as never))
  },
  stop: async () => {},
} }))
vi.stubGlobal('window', globalThis)
const idle = { status: 'idle', isStreaming: false, sessionId: null, userMessage: null, content: '', toolCalls: [], streamingPhase: null, queued: false, error: null, errorKey: null, errorArgs: null, savedBefore: 0, savedUpTo: null, failedTurns: [], maskValues: null, updatedAt: 0 }
function set(s: any) { w.state = s; for (const f of [...w.subs]) f(s) }

import { useSessionDetailSync } from './useSessionDetailSync'
import { useChatStreamState } from './useChatStreamState'
import { useStreamEndSync } from './useStreamEndSync'
import { useChatStreamSync } from '../useChatStreamSync'
import { useChatHandlers } from './useChatHandlers'

type Saved = { id: number; role: string; content: string; usage?: { failed: boolean } }
const t = ((k: string, a?: any) => (a?.error ? `${k}:${a.error}` : k)) as never

// as React's, a state's setter is one function for as long as the screen lives
function kept<T>(init: T) { const [v, set] = fakeHooks.useState<T>(init); return [v, fakeHooks.useRef(set).current] as const }

function world() {
  w.client ??= newClient()
  const saved: Record<string, Saved[]> = { A: [{ id: 1, role: 'user', content: 'A-q0' }, { id: 2, role: 'assistant', content: 'A-a0' }], B: [], }
  let nextId = 100, made = 0, asked = 0
  const creating: (() => void)[] = []
  let screen: any
  // `at` holds what comes in just before the n-th pass of a draw: React may take an answer in between two commits
  let pass = 0
  let at: Record<number, () => void> = {}
  const draw = (events: Record<number, () => void> = {}) => { pass = 0; at = events; screen = fakeRender(useBody); for (const run of Object.values(at)) run(); if (Object.keys(at).length) { at = {}; screen = fakeRender(useBody) } }
  const useBody = () => {
    const now = at[pass]; delete at[pass]; pass += 1; now?.()
    const [messages, setMessages] = kept<Message[]>([])
    const [selected, setSelected] = kept<string | null>(null)
    const [view, setView] = kept<string | null>(null)
    const [input, setInput] = kept('')
    const [stopped, setStopped] = kept<string | null>(null)
    const [loaded, setLoaded] = kept<string | null>(null)
    const [pending, setPending] = kept<string | null>(null)
    const { streamState, streamStateRef, messagesRef } = useChatStreamState({ messages })
    useSessionDetailSync({ selectedSessionId: selected, stoppedSessionId: stopped, pendingFinalSyncSessionId: pending, lastLoadedSessionId: loaded,
      setLastLoadedSessionId: setLoaded, setPendingFinalSyncSessionId: setPending, setViewSessionId: setView, setMessages: setMessages as never, streamStateRef, messagesRef })
    useChatStreamSync({ streamState, selectedSessionId: selected, viewSessionId: view, setMessages: setMessages as never })
    useStreamEndSync({ streamState, selectedSessionId: selected, setPendingFinalSyncSessionId: setPending, setMessages: setMessages as never, t })
    const h = useChatHandlers({
      input, setInput, selectedSessionId: selected, setSelectedSessionId: setSelected, setViewSessionId: setView, setStoppedSessionId: setStopped,
      setPendingFinalSyncSessionId: setPending, pinnedSessions: {}, setPinnedSessions: () => {}, setMessages: setMessages as never, isMultiSelectMode: false,
      setIsMultiSelectMode: () => {}, selectedSessionIds: new Set(), setSelectedSessionIds: () => {}, sessionsList: [], streamState, isStreaming: streamState.isStreaming,
      upsertSessionAtFront: () => {}, deleteSessionMutation: { mutate: () => {} } as never, t,
      createSessionMutation: { mutate: (_v: unknown, o: any) => { const id = `N${++made}`; creating.push(() => { saved[id] = []; o.onSuccess({ id }) }) } } as never,
    } as never)
    return { ...h, messages, selected, view, streamState }
  }
  const answerDetail = () => { const id = w.refetch.shift(); if (id) w.cache[id] = { id, messages: (saved[id] ?? []).map((m) => ({ ...m })) } }
  const end = (how: 'refused' | 'failed' | 'ok') => {
    const s = w.state
    if (s.status !== 'streaming') return false
    const done = w.ends.shift()!
    if (how !== 'refused') saved[s.sessionId].push({ id: nextId++, role: 'user', content: s.userMessage })
    if (how === 'ok') { saved[s.sessionId].push({ id: nextId++, role: 'assistant', content: `re:${s.userMessage}` }); set({ ...s, content: `re:${s.userMessage}`, status: 'completed', isStreaming: false }) }
    else set({ ...s, status: 'error', isStreaming: false, error: 'no model' })
    done(how === 'refused' ? 'refused' : 'done')
    return true
  }
  draw()
  return { draw, answerDetail, end, creating, saved, get screen() { return screen }, ask: () => { const text = `${screen.selected ?? 'new'}-q${++asked}`; void screen.handleSend(text); return text } }
}
const reset = () => { fakeUnmount(); w.client = newClient(); w.cache = {}; w.refetch = []; w.state = { ...idle }; w.subs.clear(); w.ends = [] }
afterEach(reset)
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
const texts = (m: Message[]) => m.map((x) => x.content)
const show = (m: Message[]) => m.map((x) => `${x.role[0]}${x.isTemporary ? '~' : ''}:${x.content}`)

describe('the chat list after the answers and the clicks in any order', () => {
  it('keeps the question and the saved messages on screen after leaving while the answer is waited for', async () => {
    for (const away of ['B', 'new'] as const) {
      reset()
      const x = world()
      const settle = async () => { for (let i = 0; i < 4; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() } }
      w.refetch.push('A'); x.screen.handleSelectSession('A'); await settle()
      const q = x.ask(); x.draw()
      if (away === 'B') x.screen.handleSelectSession('B')
      else x.screen.handleNewChat()
      x.draw()
      x.screen.handleSelectSession('A'); await settle()
      expect(show(x.screen.messages)).toEqual(['u:A-q0', 'a:A-a0', `u~:${q}`, 'a~:'])
    }
  })

  it('keeps a refused question that reads like the last saved one', async () => {
    reset()
    const x = world()
    x.screen.handleSelectSession('A'); x.draw()
    void x.screen.handleSend('A-q0'); x.draw()
    x.end('refused'); x.draw(); await tick()
    x.answerDetail(); x.draw(); x.draw()
    expect(show(x.screen.messages)).toEqual(['u:A-q0', 'a:A-a0', 'u:A-q0', 'a:aiChat.errorAnswer:no model'])
  })

  it('a refused first question, whatever pass the answers come before', async () => {
    const bad: string[] = []
    for (let d = 0; d < 7; d++) for (let r = 1; r < 9; r++) for (let d2 = 0; d2 < 9; d2++) {
      reset()
      const x = world(); x.ask(); x.draw(); x.creating.shift()!()
      const when: Record<number, (() => void)[]> = {}
      for (const [k, f] of [[d, () => x.answerDetail()], [r, () => x.end('refused')], [d2, () => x.answerDetail()]] as const) (when[k] ??= []).push(f)
      x.draw(Object.fromEntries(Object.entries(when).map(([k, fs]) => [k, () => fs.forEach((f) => f())])))
      for (let i = 0; i < 6; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() }
      const got = show(x.screen.messages).join(' | ')
      if (got !== 'u:new-q1 | a:aiChat.errorAnswer:no model') bad.push(`${d}/${r}/${d2}: ${got}`)
    }
    expect(bad).toEqual([])
  })

  // the saved list may hold the answer while the screen has only part of it, or the server's trimmed copy of it
  it.each(['the answer', 'the ans', '\n\nthe answer  '])('keeps one copy of an answer saved before the end of its stream comes (%j on screen)', async (content) => {
    reset()
    const x = world()
    const settle = async () => { for (let i = 0; i < 4; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() } }
    const reopen = async (cached = true) => { x.screen.handleSelectSession('B'); await settle(); if (!cached) delete w.cache.A; w.refetch.push('A'); x.screen.handleSelectSession('A'); await settle() }
    w.refetch.push('A'); x.screen.handleSelectSession('A'); await settle()
    const q = x.ask(); x.draw()
    x.saved.A.push({ id: 50, role: 'user', content: q }, { id: 51, role: 'assistant', content: 'the answer' })
    set({ ...w.state, content }); x.draw()
    for (let i = 0; i < 2; i++) {
      await reopen()
      // one question and one answer, the saved one or the letters that came
      expect(texts(x.screen.messages).slice(0, 3)).toEqual(['A-q0', 'A-a0', q])
      expect(x.screen.messages).toHaveLength(4)
    }
    // the saved list coming after the turn's bubbles: the saved answer takes their place
    await reopen(false)
    expect(texts(x.screen.messages)).toEqual(['A-q0', 'A-a0', q, 'the answer'])
  })

  // nothing is saved in a new conversation, so whatever its saved list holds is this turn
  it('keeps one copy of the first turn of a new conversation saved before the end of its stream comes', async () => {
    reset()
    const x = world()
    const q = x.ask(); x.draw(); x.creating.shift()!(); x.draw()
    x.saved.N1.push({ id: 50, role: 'user', content: q }, { id: 51, role: 'assistant', content: 'the answer' })
    set({ ...w.state, content: 'the answer' }); x.draw()
    for (let i = 0; i < 4; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() }
    expect(texts(x.screen.messages)).toEqual([q, 'the answer'])
  })

  // the cache may be gone by the time of the return (react-query drops it after a while): then the saved list comes late
  it.each(['still waiting', 'aborted', 'error'])('keeps the second of two same questions with the same answer after leaving, then %s', async (then) => {
    for (const [away, cached] of [['B', true], ['new', true], ['B', false], ['new', false]] as const) {
      reset()
      const x = world()
      x.saved.A = [{ id: 1, role: 'user', content: 'ok' }, { id: 2, role: 'assistant', content: 'yes' }]
      const settle = async () => { for (let i = 0; i < 4; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() } }
      w.refetch.push('A'); x.screen.handleSelectSession('A'); await settle()
      void x.screen.handleSend('ok'); x.draw()
      set({ ...w.state, content: 'yes' }); x.draw()
      if (away === 'B') x.screen.handleSelectSession('B')
      else x.screen.handleNewChat()
      await settle()
      if (!cached) delete w.cache.A
      x.screen.handleSelectSession('A'); await settle()
      expect(texts(x.screen.messages)).toEqual(['ok', 'yes', 'ok', 'yes'])
      if (then === 'still waiting') continue
      set({ ...w.state, status: then, isStreaming: false, error: then === 'error' ? 'no model' : null }); await settle()
      expect(texts(x.screen.messages)).toEqual(['ok', 'yes', 'ok', 'yes', ...(then === 'error' ? ['aiChat.errorAnswer:no model'] : [])])
    }
  })

  it('shows the error once under the saved letters of a failed turn still on screen', async () => {
    reset()
    const x = world()
    w.refetch.push('A'); x.screen.handleSelectSession('A'); x.draw(); x.answerDetail(); x.draw()
    const q = x.ask(); x.draw()
    set({ ...w.state, content: 'part' }); x.draw()
    x.saved.A.push({ id: 50, role: 'user', content: q }, { id: 51, role: 'assistant', content: 'part of it', usage: { failed: true } })
    set({ ...w.state, status: 'error', isStreaming: false, error: 'no model' }); x.draw()
    for (let i = 0; i < 4; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() }
    // one question, the letters that came and the error
    expect(texts(x.screen.messages)).toEqual(['A-q0', 'A-a0', q, 'part', 'aiChat.errorAnswer:no model'])
  })

  it('keeps one copy of a failed turn the server saved with its letters', async () => {
    reset()
    const x = world()
    w.refetch.push('A'); x.screen.handleSelectSession('A'); x.draw()
    const q = x.ask(); x.draw()
    x.saved.A.push({ id: 50, role: 'user', content: q }, { id: 51, role: 'assistant', content: 'part', usage: { failed: true } })
    set({ ...w.state, content: 'part', status: 'error', isStreaming: false, error: 'no model' }); x.draw()
    x.answerDetail(); x.draw(); x.draw()
    expect(show(x.screen.messages)).toEqual(['u:A-q0', 'a:A-a0', `u:${q}`, 'a:part', 'a:aiChat.errorAnswer:no model'])
  })

  it('random visits and questions (fixed seed): nothing lost, borrowed, doubled or left temporary', async () => {
    let seed = 1
    const rnd = (k: number) => { seed = (seed + 0x6d2b79f5) | 0; let v = Math.imul(seed ^ (seed >>> 15), 1 | seed); v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v; return ((v ^ (v >>> 14)) >>> 0) % k }
    const wrong: Record<string, string[]> = {}
    const note = (k: string, s: string) => { (wrong[k] ??= []).push(s) }
    const RUNS = Number(process.env.CHAT_ORDER_RUNS ?? 40000)
    for (let run = 0; run < RUNS; run++) {
      reset()
      const x = world(); const log: string[] = []; const asked: Record<string, number> = { 'A-q0': 1 }
      for (let step = 0; step < 14; step++) {
        const k = rnd(9)
        if (k === 0) { if (x.screen.selected !== 'A') w.refetch.push('A'); x.screen.handleSelectSession('A'); x.draw(); log.push('selA') }
        else if (k === 1) { if (x.screen.selected !== 'B') w.refetch.push('B'); x.screen.handleSelectSession('B'); x.draw(); log.push('selB') }
        else if (k === 2) { x.screen.handleNewChat(); x.draw(); log.push('new') }
        else if (k <= 4) { if (!x.screen.streamState.isStreaming && x.creating.length === 0 && w.state.status !== 'streaming') { const again = x.saved[x.screen.selected ?? '']?.filter((r) => r.role === 'user')
          let text: string
          if (again?.length && rnd(3) === 0) { text = again[again.length - 1].content; void x.screen.handleSend(text) } else text = x.ask()
          asked[text] = (asked[text] ?? 0) + 1; log.push('ask ' + text); x.draw() } }
        else if (k === 5) { if (x.creating.length) { x.creating.shift()!(); log.push('made'); x.draw() } }
        else if (k === 6) { x.answerDetail(); log.push('detail') }
        else { const how = (['refused', 'refused', 'failed', 'ok'] as const)[rnd(4)]; x.draw(); if (x.end(how)) { log.push(how); x.draw() } }
        if (rnd(3) > 0) {
          const mid: Record<number, () => void> = {}
          if (rnd(2) && w.state.status === 'streaming') { const p = 1 + rnd(4); const how = (['refused', 'refused', 'failed', 'ok'] as const)[rnd(4)]; mid[p] = () => { if (x.end(how)) log.push(`(${how}@${p})`) } }
          if (rnd(2)) { const p = 5 + rnd(3); mid[p] = () => { x.answerDetail(); log.push(`(detail@${p})`) } } else if (rnd(2) > 0) { const p = rnd(4); if (!mid[p]) mid[p] = () => { x.answerDetail(); log.push(`(detail@${p})`) } }
          x.draw(mid); log.push('.'); if (rnd(2)) await tick()
        }
      }
      while (x.creating.length) { x.creating.shift()!(); log.push('made') }
      x.draw(); if (w.state.status === 'streaming') { x.end('refused'); log.push('refused'); x.draw() }
      for (let i = 0; i < 8; i++) { x.draw(); await tick(); x.answerDetail(); x.draw() }
      const m = x.screen.messages as Message[]
      const sel = x.screen.selected as string | null
      const at = `${log.join(' ')} => [${sel}] ${show(m).join(' | ')}`
      const said = m.filter((b) => b.role === 'user').map((b) => b.content)
      if (said.some((c) => said.filter((d) => d === c).length > (asked[c] ?? 0))) note('shown twice', at)
      if (m.some((b) => b.isTemporary)) note('left temporary', at)
      if (said.some((c) => sel === null || !(c.startsWith(`${sel}-`) || (sel.startsWith('N') && c.startsWith('new-'))))) note('of another conversation', at)
      // the messages the conversation had before this screen; newer ones over an older cached list are another matter
      // left out: a saved list that first comes after several turns ended and holds no more than they show is not put up
      // (the turns' answers may not be in it yet)
      const keptTurns = m.every((b) => b.id === undefined) && x.saved.A.length <= m.length
      if (sel === 'A' && !keptTurns && ['A-q0', 'A-a0'].some((c) => !m.some((b) => b.content === c))) note('old messages gone', at)
      const last = m.findIndex((b, i) => b.content.startsWith('aiChat.errorAnswer') && m[i - 1]?.role !== 'user')
      if (last !== -1) note('failure with no question above it', at)
    }
    const counts = Object.fromEntries(Object.entries(wrong).map(([k, v]) => [k, v.length]))
    if (Object.keys(counts).length) console.log(JSON.stringify(counts) + '\n' + Object.entries(wrong).map(([k, v]) => `${k}\n  ${v.sort((a, b) => a.length - b.length).slice(0, 6).join('\n  ')}`).join('\n'))
    expect(counts).toEqual({})
  }, 60000)
})
