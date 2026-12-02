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
// question, so it goes back in the input while its conversation is the one on screen, unless something was typed there
// meanwhile; the input is one for every conversation, so a refusal that comes once another conversation or New chat is
// on screen leaves it alone. The bubble and the reason stay, and the files leave the input as on any send. A question the
// server took leaves the input as it was.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: () => {}, refetchQueries: () => {} }) }))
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
    items, setItems: () => {}, refusals: [], setRefusals: () => {}, latest: () => items,
    clear: () => { items = []; cleared += 1 }, reading: false, busy: () => false, queue: async () => {}, question: () => cleared,
  } as unknown as AttachmentState
  return { state, cleared: () => cleared }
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
  return { sentInput, input, messages, cleared: attached.cleared(), body, asked, state: chatStreamManager.getState() }
}

afterEach(() => {
  fakeUnmount()
  chatStreamManager.reset()
  vi.unstubAllGlobals()
})

describe('AI Chat: a question the server refuses goes back in the input', () => {
  it.each([[400, 'attachmentsOff'], [413, 'attachmentTooManyImages'], [413, 'attachmentTextTooLarge']])(
    'a %i (%s) puts the question back; its files left the input when it was sent', async (status, key) => {
      const sent = await send(refusal(status, key))
      expect(sent.sentInput, 'the input empties as the question goes').toBe('')
      expect(sent.body.attachments.map((a: { name: string }) => a.name)).toEqual(['app.log'])
      expect(sent.cleared).toBe(1)
      expect(sent.state).toMatchObject({ status: 'error', errorKey: key, userMessage: QUESTION })
      expect(sent.input).toBe(QUESTION)
      expect(sent.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([QUESTION])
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
    // the reason stays with the question's own conversation
    expect(sent.state).toMatchObject({ status: 'error', sessionId: 's1', userMessage: QUESTION, errorKey: 'attachmentTooManyImages' })
  })

  it('a person who went to another conversation and came back gets the question back', async () => {
    const sent = await send(refusal(400, 'attachmentsOff'), { moves: ['s2', 's1'] })
    expect(sent.input).toBe(QUESTION)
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
