import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

// The sign-in page reads whether single sign-on is set up. A read that failed says so, with no reason from the server
// (nobody is signed in yet), and offers to read again; it is not read again by itself.

const seen = vi.hoisted(() => ({ query: '', failed: true, retry: undefined as unknown }))

vi.mock('react-router-dom', () => ({ useLocation: () => ({ state: null }), useNavigate: () => () => {}, useSearchParams: () => [new URLSearchParams(seen.query)] }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (o: { queryKey: unknown[]; retry?: unknown }) => {
    if (o.queryKey[0] !== 'oidc-config') return { data: { configured: true }, isFetching: false }
    seen.retry = o.retry
    return seen.failed
      ? { data: undefined, isError: true, error: Object.assign(new Error('dial tcp 10.0.0.1:8080'), { response: { status: 502, data: { detail: 'upstream auth-service:8004' } } }), refetch: () => {} }
      : { data: { enabled: false, password_login: 'on', registration: false }, isError: false, refetch: () => {} }
  },
  useMutation: () => ({ mutate: () => {}, isPending: false, isError: false, error: null }),
  useQueryClient: () => ({ clear: () => {}, setQueryData: () => {} }),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, o?: { defaultValue?: string }) => o?.defaultValue ?? _k }) }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/services/auth', () => ({ clearRedirectAfterLogin: () => {}, clearSessionEndedNotice: () => {}, getRedirectAfterLogin: () => null, sessionEndedNotice: () => false }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ forgetCluster: () => {} }) }))
vi.mock('@/components/login/LoginHero', () => ({ LoginHero: () => null }))

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import Login from './Login'

describe('single sign-on that could not be read', () => {
  it('says so with a retry, keeps the password form and shows nothing of the failure', () => {
    seen.failed = true
    const out = renderToStaticMarkup(createElement(Login))
    expect(out).toContain('data-testid="sso-unread"')
    expect(out).toContain('Could not check whether single sign-on is available.')
    expect(out).toContain('data-testid="sso-unread-retry"')
    expect(out).toContain('type="password"')
    expect(out).not.toContain('10.0.0.1')
    expect(out).not.toContain('auth-service')
    expect(seen.retry).toBe(false)
  })

  it('still says why the sign-in that came back failed, and nothing of the address', () => {
    seen.failed = true
    seen.query = 'error=oidc_denied'
    const out = renderToStaticMarkup(createElement(Login))
    expect(out).toContain('data-testid="sso-error"')
    expect(out).toContain('Sign-in was cancelled or refused by the identity provider.')
    seen.query = 'error=upstream-10.0.0.1'
    const other = renderToStaticMarkup(createElement(Login))
    expect(other).toContain('Single sign-on failed. Try again.')
    expect(other).not.toContain('10.0.0.1')
    seen.query = ''
  })

  it('says nothing when the read answered', () => {
    seen.failed = false
    expect(renderToStaticMarkup(createElement(Login))).not.toContain('sso-unread')
  })

  it('has the words in both languages', () => {
    expect((en.login.errors as Record<string, string>).ssoUnread).toBeTruthy()
    expect((ko.login.errors as Record<string, string>).ssoUnread).toBeTruthy()
  })
})
