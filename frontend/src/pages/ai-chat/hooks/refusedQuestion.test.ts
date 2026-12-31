import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { AttachmentState } from '@/components/ChatAttachments/state'
import type { AttachmentLimits } from '@/services/api/types'
import type { PendingAttachment } from '@/services/chatAttachments'
import { chatStreamManager } from '@/services/chatStreamManager'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { Message } from '../types'
import { useChatHandlers } from './useChatHandlers'

// AI Chat when the server refuses a question (a 400 or a 413 for its files, any status but 401): the server took no
// question, so it goes back in the input with its files while its conversation is the one on screen, unless something
// was typed there meanwhile; the input is one for every conversation, so a refusal that comes once another conversation
// or New chat is on screen leaves it alone, and the question, its files and the reason come back when its conversation
// is opened again. The bubble and the reason stay, and the files leave the input as on any send. A question the server
// took leaves the input as it was.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ getQueryData: () => undefined, invalidateQueries: () => {}, refetchQueries: () => {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))

const t = ((key: string) => key) as unknown as TFunction
const QUESTION = 'why does web fail?'
const LIMITS: AttachmentLimits = {
  maxImages: 8, maxImageMB: 20, imageMaxEdge: 2576, maxTextFiles: 10, maxTextFileMB: 2, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}
const LOG: PendingAttachment = { id: 'f1', kind: 'text', name: 'app.log', mediaType: 'text/plain', data: 'RVJST1IK', bytes: 6, lines: 1 }
const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
const refusal = (status: number, key: string) =>
  new Response(JSON.stringify({ detail: 'refused', error_key: key, error_args: { name: 'app.log', count: 1 } }), { status })

function files() {
  let items = [LOG]
  let cleared = 0
  const state = {
    items, setItems: (next: PendingAttachment[]) => { items = next }, refusals: [], setRefusals: () => {}, latest: () => items,
    clear: () => { items = []; cleared += 1 }, reading: false, busy: () => false, queue: async () => {}, question: () => cleared,
  } as unknown as AttachmentState
  return { state, cleared: () => cleared, names: () => items.map((a) => a.name) }
}

// One question sent from the conversation `from` (null: a new one, made as `s-new`), the page drawn again after it, then
// the conversations of `moves` on screen in turn while the request is on its way, with `meanwhile` typed into the input;
// then the server answers.
async function send(answer: Response, { meanwhile = '', withFiles = true, from = 's1' as string | null, moves = [] as (string | null)[] } = {}) {
  vi.stubGlobal('window', globalThis)
  let reply!: (response: Response) => void
  const fetched = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>((resolve) => (reply = resolve)))
  vi.stubGlobal('fetch', fetched)
  let input = QUESTION
  let selected = from
  let messages: Message[] = []
  const attached = files()
  const draw = () => fakeRender(() => useChatHandlers({
    input,
    setInput: (next: string | ((now: string) => string)) => { input = typeof next === 'function' ? next(input) : next },
    selectedSessionId: selected,
    setSelectedSessionId: (next: string | null | ((now: string | null) => string | null)) => {
      selected = typeof next === 'function' ? next(selected) : next
    },
    setViewSessionId: () => {}, setStoppedSessionId: () => {}, setPendingFinalSyncSessionId: () => {}, setPinnedSessions: () => {},
    upsertSessionAtFront: () => {},
    createSessionMutation: { mutate: (_vars: unknown, how: { onSuccess: (made: { id: string }) => void }) => how.onSuccess({ id: 's-new' }) },
    setMessages: (next: Message[] | ((prev: Message[]) => Message[])) => { messages = typeof next === 'function' ? next(messages) : next },
    isStreaming: false, attachments: withFiles ? { limits: LIMITS, state: attached.state } : undefined, t,
  } as never))
  await draw().handleSend()
  const sentInput = input
  draw()
  for (const conversation of moves) {
    selected = conversation
    draw()
  }
  input = meanwhile
  await vi.waitFor(() => expect(fetched).toHaveBeenCalled())
  reply(answer)
  await vi.waitFor(() => expect(chatStreamManager.getState().isStreaming).toBe(false), { timeout: 5000 })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const body = JSON.parse(String(fetched.mock.calls[0][1].body))
  const asked = String(fetched.mock.calls[0][0])
  return {
    sentInput, input, messages, cleared: attached.cleared(), files: attached.names(), body, asked, state: chatStreamManager.getState(),
    // the page after the answer: drawn again, and the input, its files and the conversation on screen as they are now
    draw, now: () => ({ input, files: attached.names(), selected }),
  }
}

afterEach(() => {
  fakeUnmount()
  chatStreamManager.reset()
  vi.unstubAllGlobals()
})

describe('AI Chat: a question the server refuses goes back in the input', () => {
  it.each([[400, 'attachmentsOff'], [413, 'attachmentTooManyImages'], [413, 'attachmentTextTooLarge']])(
    'a %i (%s) puts the question back with the files that left the input when it was sent', async (status, key) => {
      const sent = await send(refusal(status, key))
      expect(sent.sentInput, 'the input empties as the question goes').toBe('')
      expect(sent.body.attachments.map((a: { name: string }) => a.name)).toEqual(['app.log'])
      expect(sent.cleared).toBe(1)
      expect(sent.state).toMatchObject({ status: 'error', errorKey: key, userMessage: QUESTION })
      expect(sent.input).toBe(QUESTION)
      expect(sent.files).toEqual(['app.log'])
      expect(sent.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([QUESTION])
      // its bubble and the reason show in the conversation, so no line under it
      expect(sent.draw().notSentReason).toBeNull()
    })

  it('a refusal of a question without files puts it back too', async () => {
    const sent = await send(new Response('{"detail":"audit unavailable"}', { status: 503 }), { withFiles: false })
    expect(sent.body.attachments).toBeUndefined()
    expect(sent.input).toBe(QUESTION)
  })

  it('what was typed while the request was on its way stays', async () => {
    const sent = await send(refusal(413, 'attachmentTooManyImages'), { meanwhile: 'and the logs?' })
    expect(sent.input).toBe('and the logs?')
  })

  it.each([
    ['another conversation', ['s2']],
    ['New chat', [null]],
  ])('a refusal that comes once %s is on screen leaves that input alone', async (_name, moves) => {
    const sent = await send(refusal(413, 'attachmentTooManyImages'), { moves })
    expect(sent.input).toBe('')
    expect(sent.files).toEqual([])
    expect(sent.draw().notSentReason).toBeNull()
    // the reason stays with the question's own conversation
    expect(sent.state).toMatchObject({ status: 'error', sessionId: 's1', userMessage: QUESTION, errorKey: 'attachmentTooManyImages' })
  })

  it('a person who went to another conversation and came back gets the question back', async () => {
    const sent = await send(refusal(400, 'attachmentsOff'), { moves: ['s2', 's1'] })
    expect(sent.input).toBe(QUESTION)
    expect(sent.files).toEqual(['app.log'])
  })

  it.each([[503, 'streamHttp'], [413, 'attachmentTooManyImages']])(
    'a %i refused while another conversation is on screen comes back with its files and the reason when its conversation opens again',
    async (status, key) => {
      const sent = await send(refusal(status, key), { moves: ['s2'] })
      expect(sent.now()).toEqual({ input: '', files: [], selected: 's2' })

      sent.draw().handleSelectSession('s1')
      expect(sent.now()).toEqual({ input: QUESTION, files: ['app.log'], selected: 's1' })
      // the reason the stream gave, in the screen's words (t gives the key here)
      expect(sent.draw().notSentReason).toBe(`aiChat.error.${key}`)

      // it belongs to that conversation: gone on another, and not again on coming back
      sent.draw().handleSelectSession('s2')
      expect(sent.draw().notSentReason).toBeNull()
      sent.draw().handleSelectSession('s1')
      expect(sent.draw().notSentReason).toBeNull()
      expect(sent.now().files).toEqual(['app.log'])
    })

  it('a question refused while New chat is on screen comes back when its conversation opens, and New chat clears the line', async () => {
    const sent = await send(refusal(503, 'streamHttp'), { moves: [null] })
    expect(sent.now()).toEqual({ input: '', files: [], selected: null })
    sent.draw().handleSelectSession('s1')
    expect(sent.now().input).toBe(QUESTION)
    expect(sent.draw().notSentReason).toBe('aiChat.error.streamHttp')
    sent.draw().handleNewChat()
    expect(sent.draw().notSentReason).toBeNull()
  })

  it('what was typed in the other conversation stays when the refused question comes back; the reason shows', async () => {
    const sent = await send(refusal(413, 'attachmentTooManyImages'), { moves: ['s2'], meanwhile: 'and the nodes?' })
    sent.draw().handleSelectSession('s1')
    expect(sent.now().input).toBe('and the nodes?')
    expect(sent.draw().notSentReason).toBe('aiChat.error.attachmentTooManyImages')
  })

  it('a question sent from the conversation it came back to clears the line', async () => {
    const sent = await send(refusal(503, 'streamHttp'), { moves: ['s2'] })
    sent.draw().handleSelectSession('s1')
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    await sent.draw().handleSend()
    expect(sent.draw().notSentReason).toBeNull()
  })

  it('the first question of a new conversation goes back in its input, as the page names it with its new id', async () => {
    const sent = await send(refusal(413, 'attachmentTextTooLarge'), { from: null })
    expect(sent.asked).toContain('/sessions/s-new/chat')
    expect(sent.input).toBe(QUESTION)
  })

  it('and once New chat is on screen, it does not', async () => {
    const sent = await send(refusal(413, 'attachmentTextTooLarge'), { from: null, moves: [null] })
    expect(sent.input).toBe('')
  })

  it.each([
    ['an answer', () => new Response(sse({ content: 'It ran out of memory.' }, '[DONE]'))],
    ['an error event after the question was taken', () => new Response(sse({ error: 'the model failed', error_key: 'modelCall' }, '[DONE]'))],
  ])('%s leaves the input empty', async (_name, answer) => {
    const sent = await send(answer())
    expect(sent.sentInput).toBe('')
    expect(sent.input).toBe('')
  })
})

describe('AI Chat: a first question whose conversation was still being made when the screen went', () => {
  it('is back in the input of the screen drawn again, once', () => {
    let input = QUESTION
    const draw = () => fakeRender(() => useChatHandlers({
      input,
      setInput: (next: string | ((now: string) => string)) => { input = typeof next === 'function' ? next(input) : next },
      selectedSessionId: null, setSelectedSessionId: () => {}, setViewSessionId: () => {}, setStoppedSessionId: () => {},
      setPendingFinalSyncSessionId: () => {}, setPinnedSessions: () => {}, upsertSessionAtFront: () => {}, setMessages: () => {},
      // react-query calls none of these once the screen that asked is gone
      createSessionMutation: { mutate: () => {} }, isStreaming: false, t,
    } as never))
    void draw().handleSend()
    draw()
    expect(input).toBe('')
    fakeUnmount()
    draw()
    expect(input).toBe(QUESTION)
    fakeUnmount()
    input = ''
    draw()
    expect(input).toBe('')
  })
})
