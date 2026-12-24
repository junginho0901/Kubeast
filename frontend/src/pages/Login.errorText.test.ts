import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

// A refused password says to check what was typed; any other failure says to try again. Neither says which of the two
// was wrong or whether the account exists.

const seen = vi.hoisted(() => ({ status: 401 }))

vi.mock('react-router-dom', () => ({ useLocation: () => ({ state: null }), useNavigate: () => () => {}, useSearchParams: () => [new URLSearchParams()] }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryKey[0] === 'oidc-config' ? { enabled: false, password_login: 'on', registration: false } : { configured: true },
    isFetching: false,
  }),
  useMutation: (o: { mutationFn: () => Promise<unknown> }) => {
    const login = o.mutationFn.toString().includes('login')
    return { mutate: () => {}, isPending: false, isError: login, error: login ? { response: { status: seen.status } } : null }
  },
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

afterEach(() => { seen.status = 401 })

describe('a failed sign-in', () => {
  it('says to check the email and password on a 401', () => {
    const out = renderToStaticMarkup(createElement(Login))
    expect(out).toContain('Check your email and password.')
    expect(out).not.toContain('Try again in a moment.')
  })

  it.each([403, 429, 500])('says to try again on a %s', (status) => {
    seen.status = status
    const out = renderToStaticMarkup(createElement(Login))
    expect(out).toContain('Could not sign in. Try again in a moment.')
    expect(out).not.toContain('Check your email and password.')
  })

  it('has the words in both languages', () => {
    expect(en.login.errors.badCredentials).toBeTruthy()
    expect(ko.login.errors.badCredentials).toBeTruthy()
  })
})
