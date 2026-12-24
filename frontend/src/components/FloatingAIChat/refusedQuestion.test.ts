import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { AttachmentState } from '@/components/ChatAttachments/state'
import type { AttachmentLimits } from '@/services/api/types'
import type { PendingAttachment } from '@/services/chatAttachments'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { floatingChatStreamManager } from '@/services/floatingChatStreamManager'

// The floating chat when the server refuses a question (a 400 or a 413 for its files, any status but 401): the panel's
// submit answers false, as when the conversation could not be made, and the input puts the question back unless something
// was typed there meanwhile; the files left the input as on any send. A question the server took leaves the input empty.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key }),
}))
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: () => ({ data: undefined, error: null }),
  useMutation: () => ({ mutateAsync: made.session, isPending: false, error: null }),
}))
const made = vi.hoisted(() => ({ session: vi.fn(), removed: vi.fn(async (_id: string) => {}) }))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  return { ...real, api: { ...real.api, deleteSession: made.removed } }
})
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => ({ ref: { current: null }, atBottom: true, scrollToBottom: vi.fn() }) }))
vi.mock('@/hooks/useEarlierMessages', () => ({ useEarlierMessages: () => ({ loading: false, error: null, load: vi.fn() }) }))

import { ChatPanel } from './ChatPanel'
import { InputArea } from './InputArea'
import { SuggestedQuestions } from './SuggestedQuestions'

const QUESTION = 'why does web fail?'
const LIMITS: AttachmentLimits = {
  maxImages: 8, maxImageMB: 20, imageMaxEdge: 2576, maxTextFiles: 10, maxTextFileMB: 2, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}
const LOG: PendingAttachment = { id: 'f1', kind: 'text', name: 'app.log', mediaType: 'text/plain', data: 'RVJST1IK', bytes: 6, lines: 1 }
const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
const refusal = (status: number, key: string) =>
  new Response(JSON.stringify({ detail: 'refused', error_key: key, error_args: { name: 'app.log', count: 1 } }), { status })
let conversation = 0

// The open panel with a file picked: its submit, the body each request sent and the input's files.
function panel() {
  const sessionId = `refused-${++conversation}`
  const draw = () => fakeRender(() => ChatPanel({
    onClose: () => {}, getSnapshot: () => ({}) as never, consumeContextChanged: () => false, visible: true, docked: false,
    sessionId, onSessionIdChange: () => {}, fileLimits: LIMITS,
  }))
  let tree = draw()
  const input = () => elementsOf(tree, (_props, type) => type === InputArea)[0].props
  const files = () => (input().attachments as { state: AttachmentState }).state
  files().setItems([LOG])
  tree = draw()
  return { submit: input().onSubmit as (question: string) => Promise<unknown>, files }
}

function answering(answer: () => Response) {
  vi.stubGlobal('window', globalThis)
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => answer())
  vi.stubGlobal('fetch', fetched)
  return () => fetched.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
}

// The input on its own: what the box holds, typing, and Send.
function input(onSubmit: (question: string) => unknown) {
  const draw = () => fakeRender(() => InputArea({ inputRef: { current: null }, onSubmit, onStop: () => {}, isStreaming: false }))
  let tree = draw()
  const box = () => elementsOf(tree, (props) => props['data-testid'] === 'floating-chat-input')[0].props
  return {
    type(text: string) {
      (box().onChange as (e: unknown) => void)({ target: { value: text } })
      tree = draw()
    },
    send() {
      const [form] = elementsOf(tree, (_props, type) => type === 'form');
      (form.props.onSubmit as (e: unknown) => void)({ preventDefault: () => {} })
      tree = draw()
    },
    value() {
      tree = draw()
      return box().value
    },
  }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

// The open panel of an empty conversation, no files: its suggestions' pick and what it hands the input to put back.
function suggestions() {
  const sessionId = `picked-${++conversation}`
  const draw = () => fakeRender(() => ChatPanel({
    onClose: () => {}, getSnapshot: () => ({}) as never, consumeContextChanged: () => false, visible: true, docked: false,
    sessionId, onSessionIdChange: () => {},
  }))
  let tree = draw()
  return {
    pick(question: string) {
      (elementsOf(tree, (_props, type) => type === SuggestedQuestions)[0].props.onPick as (q: string) => void)(question)
    },
    back() {
      tree = draw()
      return elementsOf(tree, (_props, type) => type === InputArea)[0].props.back
    },
  }
}

// The input on its own, handed a question to put back after it was drawn (as the panel hands a refused suggestion).
function inputGiven(first: { text: string } | null) {
  let back = first
  const draw = () => fakeRender(() => InputArea({ inputRef: { current: null }, onSubmit: () => undefined, onStop: () => {}, isStreaming: false, back }))
  let tree = draw()
  const box = () => elementsOf(tree, (props) => props['data-testid'] === 'floating-chat-input')[0].props
  return {
    give(next: { text: string } | null) {
      back = next
      tree = draw()
    },
    type(text: string) {
      (box().onChange as (e: unknown) => void)({ target: { value: text } })
      tree = draw()
    },
    value() {
      tree = draw()
      return box().value
    },
  }
}

afterEach(async () => {
  fakeUnmount()
  await floatingChatStreamManager.stop()
  floatingChatStreamManager.reset()
  vi.unstubAllGlobals()
})

describe('floating chat: a question the server refuses goes back in the input', () => {
  it.each([[400, 'attachmentsOff'], [413, 'attachmentTooManyImages'], [413, 'attachmentTextTooLarge']])(
    "the panel's submit answers false for a %i (%s), after its files left the input", async (status, key) => {
      const bodies = answering(() => refusal(status, key))
      const { submit, files } = panel()
      expect(await submit(QUESTION)).toBe(false)
      expect(bodies().map((b) => b.attachments.map((a: { name: string }) => a.name))).toEqual([['app.log']])
      expect(files().latest()).toEqual([])
      expect(floatingChatStreamManager.getState()).toMatchObject({ status: 'error', errorKey: key, userMessage: QUESTION })
    })

  it('a first question is not asked of a cluster switched to while the conversation was made', async () => {
    const bodies = answering(() => new Response(sse({ content: 'x' }, '[DONE]')))
    setCurrentClusterRef('kind-a')
    made.session.mockImplementationOnce(async () => {
      setCurrentClusterRef('kind-b')
      return { id: 'made-1' }
    })
    const chosen = vi.fn()
    const tree = fakeRender(() => ChatPanel({ onClose: () => {}, getSnapshot: () => ({}) as never, consumeContextChanged: () => false, visible: true, docked: false, sessionId: null, onSessionIdChange: chosen }))
    const submit = elementsOf(tree, (_props, type) => type === InputArea)[0].props.onSubmit as (question: string) => Promise<unknown>
    expect(await submit(QUESTION)).toBe(false)
    expect(bodies()).toEqual([])
    expect(chosen).not.toHaveBeenCalled()
    expect(made.removed.mock.calls).toEqual([['made-1']])
    setCurrentClusterRef('')
  })

  it("the panel's submit does not answer false for a question the server took", async () => {
    answering(() => new Response(sse({ content: 'It ran out of memory.' }, '[DONE]')))
    expect(await panel().submit(QUESTION)).toBeUndefined()
  })

  it('the input puts back a question its submit answered false for', async () => {
    const box = input(async () => false)
    box.type(QUESTION)
    box.send()
    expect(box.value(), 'the input empties as the question goes').toBe('')
    await settled()
    expect(box.value()).toBe(QUESTION)
  })

  it('what was typed while the request was on its way stays', async () => {
    let refuse!: (sent: boolean) => void
    const box = input(() => new Promise<boolean>((resolve) => (refuse = resolve)))
    box.type(QUESTION)
    box.send()
    box.type('and the logs?')
    refuse(false)
    await settled()
    expect(box.value()).toBe('and the logs?')
  })

  it('a question its submit took leaves the input empty', async () => {
    const box = input(async () => undefined)
    box.type(QUESTION)
    box.send()
    await settled()
    expect(box.value()).toBe('')
  })
})

// A suggestion button sends its question without going through the input, so the input cannot put it back itself: the
// panel hands a suggestion it did not send to the input, which puts it in an empty box as it does a typed question.
describe('floating chat: a suggested question the server refuses goes in the input', () => {
  it.each([[400, 'attachmentsOff'], [503, 'modelUnavailable']])('a %i (%s) to a picked suggestion hands it to the input', async (status, key) => {
    const bodies = answering(() => refusal(status, key))
    const panel = suggestions()
    expect(panel.back()).toBeNull()
    panel.pick(QUESTION)
    await vi.waitFor(() => expect(panel.back()).toEqual({ text: QUESTION }))
    expect(bodies().map((b) => b.message)).toEqual([QUESTION])
    expect(floatingChatStreamManager.getState()).toMatchObject({ status: 'error', errorKey: key, userMessage: QUESTION })
  })

  it('a suggestion the server took hands the input nothing', async () => {
    answering(() => new Response(sse({ content: 'It ran out of memory.' }, '[DONE]')))
    const panel = suggestions()
    panel.pick(QUESTION)
    await vi.waitFor(() => expect(floatingChatStreamManager.getState().status).toBe('completed'))
    await settled()
    expect(panel.back()).toBeNull()
  })

  it('the input puts a question handed to it in an empty box, and each one handed again', () => {
    const box = inputGiven(null)
    box.give({ text: QUESTION })
    expect(box.value()).toBe(QUESTION)
    box.type('')
    box.give({ text: QUESTION })
    expect(box.value()).toBe(QUESTION)
  })

  it('what was typed meanwhile stays, and a question handed before the input was drawn is not put back', () => {
    const typed = inputGiven(null)
    typed.type('and the logs?')
    typed.give({ text: QUESTION })
    expect(typed.value()).toBe('and the logs?')
    fakeUnmount()
    expect(inputGiven({ text: QUESTION }).value()).toBe('')
  })
})
