import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  location: { pathname: '/ai-chat', search: '', state: null as unknown },
  context: null as null | Record<string, unknown>,
  post: vi.fn(),
}))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-router-dom', () => ({ useNavigate: () => h.navigate, useLocation: () => h.location }))
vi.mock('@/services/api/client', () => ({ client: { post: h.post, get: h.post } }))
vi.mock('./AIChatContext', () => ({ AIChatContext: { Provider: 'Provider' } }))

import { AIChatProvider } from './AIChatProvider'
import { MAX_DRAFT, routeStateOf } from './routeState'

const draw = () => {
  const tree = fakeRender(() => AIChatProvider({ children: null })) as { props: { value: Record<string, unknown> } }
  return tree.props.value
}

afterEach(() => {
  fakeUnmount()
  h.navigate.mockReset()
  h.post.mockReset()
  h.location.state = null
})

describe('what a screen hands to AI Chat in the router state', () => {
  it('reads a session and a draft, within their limits, and nothing else', () => {
    expect(routeStateOf({ session: 's1', draft: 'hello', other: 1 })).toEqual({ session: 's1', draft: 'hello' })
    expect(routeStateOf({ session: 'x'.repeat(65), draft: 'y'.repeat(MAX_DRAFT + 1) })).toEqual({ session: null, draft: null })
    expect(routeStateOf({ session: 5, draft: {} })).toEqual({ session: null, draft: null })
    expect(routeStateOf(null)).toEqual({ session: null, draft: null })
  })

  it('opens the named session, fills the input, sends nothing and takes the state off the entry', () => {
    h.location.state = { session: 's1', draft: 'make this' }
    const value = draw()
    expect(value.selectedSessionId).toBe('s1')
    expect(value.input).toBe('make this')
    expect(h.post).not.toHaveBeenCalled()
    expect(h.navigate).toHaveBeenCalledWith('/ai-chat', { replace: true, state: null })
  })

  it('starts as before with no state, and does not touch the history entry', () => {
    const value = draw()
    expect(value.selectedSessionId).toBeNull()
    expect(value.input).toBe('')
    expect(h.navigate).not.toHaveBeenCalled()
  })
})
