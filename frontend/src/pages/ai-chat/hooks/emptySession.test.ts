import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import { useSessionMutations } from './useSessionMutations'

// A first question's conversation made after the screen went is one no question will be sent to (the question goes back in
// the input, refusedQuestion.test.ts): it is deleted. One made while the screen is there stays.

type Made = (session: { id: string }, vars: unknown, ctx: unknown) => unknown
const calls = vi.hoisted(() => ({ made: [] as unknown[], removed: vi.fn(async () => {}) }))

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
  useMutation: (options: unknown) => { calls.made.push(options); return options },
}))
vi.mock('@/services/api', () => ({ api: { deleteSession: calls.removed, createSession: async () => ({ id: 's-new' }) } }))

const screen = () => {
  const listed = vi.fn()
  const hook = fakeRender(() => useSessionMutations({ upsertSessionAtFront: listed, setPinnedSessions: () => {} } as never))
  const made = (hook.createSessionMutation as unknown as { onSuccess: Made }).onSuccess
  return { listed, make: () => made({ id: 's-new' }, {}, { optimisticId: 'temp:1' }) }
}
afterEach(() => { fakeUnmount(); calls.removed.mockClear() })

describe('the conversation made for a first question', () => {
  it('is listed and kept while the screen is there', async () => {
    const { listed, make } = screen()
    await make()
    expect(calls.removed).not.toHaveBeenCalled()
    expect(listed).toHaveBeenCalled()
  })

  it('is deleted, and it alone, when the screen went before it was made', async () => {
    const { make } = screen()
    fakeUnmount()
    await make()
    expect(calls.removed.mock.calls).toEqual([['s-new']])
  })
})
