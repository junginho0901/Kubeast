import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { Message } from '../types'
import { useSessionDetailSync } from './useSessionDetailSync'

// A new conversation whose first question was refused: the saved session is empty, and the bubbles on screen are still
// the temporary ones of the turn when the effect runs again for the session it just marked as loaded.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
let detail: { id: string; messages: { id: number; role: string; content: string }[] } = { id: 's-new', messages: [] }
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: detail }), useQueryClient: () => ({ refetchQueries: () => {} }) }))
vi.mock('@/services/api', () => ({ api: {} }))

afterEach(() => {
  fakeUnmount()
  detail = { id: 's-new', messages: [] }
})

// The saved messages of a conversation arrive after a question was asked in it.
function arrive(status: string, shown: Message[], saved: string[]) {
  detail = { id: 's1', messages: saved.map((content, i) => ({ id: i + 1, role: i % 2 ? 'assistant' : 'user', content })) }
  let messages = shown
  const messagesRef = { current: messages }
  fakeRender(() => useSessionDetailSync({
    selectedSessionId: 's1', stoppedSessionId: null, pendingFinalSyncSessionId: null, lastLoadedSessionId: null,
    setLastLoadedSessionId: () => {}, setPendingFinalSyncSessionId: () => {}, setViewSessionId: () => {},
    setMessages: (next) => { messages = typeof next === 'function' ? next(messages) : next; messagesRef.current = messages },
    streamStateRef: { current: { sessionId: 's1', status, userMessage: 'again?' } } as never, messagesRef,
  }))
  return messages.map((m) => m.content)
}

describe('useSessionDetailSync', () => {
  it('keeps a refused question and its reason below the saved messages that arrive after it', () => {
    const shown: Message[] = [{ role: 'user', content: 'again?', isTemporary: false }, { role: 'assistant', content: 'no model' }]
    expect(arrive('error', shown, ['q0', 'a0'])).toEqual(['q0', 'a0', 'again?', 'no model'])
    expect(arrive('error', shown, ['q0'])).toEqual(['q0', 'again?', 'no model'])
  })

  it('keeps a question on its way below them too, and shows none twice once it is saved', () => {
    const shown: Message[] = [{ role: 'user', content: 'again?', isTemporary: true }, { role: 'assistant', content: '', isTemporary: true }]
    expect(arrive('streaming', shown, ['q0', 'a0'])).toEqual(['q0', 'a0', 'again?', ''])
    expect(arrive('streaming', shown, ['q0', 'a0', 'again?'])).toEqual(['q0', 'a0', 'again?', ''])
    // the first question of a new conversation, saved before its first letter: the waiting bubble stays
    expect(arrive('streaming', shown, ['again?'])).toEqual(['again?', ''])
  })

  it('keeps the bubbles on screen when the saved session is still empty', () => {
    let messages: Message[] = [
      { role: 'user', content: 'why does web fail?', isTemporary: true },
      { role: 'assistant', content: '', isTemporary: true },
    ]
    const messagesRef = { current: messages }
    const streamStateRef = { current: { sessionId: 's-new', status: 'error' } }
    let loaded: string | null = null
    const draw = () => fakeRender(() => useSessionDetailSync({
      selectedSessionId: 's-new', stoppedSessionId: null, pendingFinalSyncSessionId: null, lastLoadedSessionId: loaded,
      setLastLoadedSessionId: (id) => { loaded = id }, setPendingFinalSyncSessionId: () => {}, setViewSessionId: () => {},
      setMessages: (next) => { messages = typeof next === 'function' ? next(messages) : next; messagesRef.current = messages },
      streamStateRef: streamStateRef as never, messagesRef,
    }))
    draw()
    draw()
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant'])
  })
})
