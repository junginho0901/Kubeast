import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// After a password sign-in the page is left by replacing the /login entry. A push would leave /login behind the page the
// person asked for, so closing a window that went back one step (navigate(-1)) landed on the sign-in form again.

const seen = vi.hoisted(() => ({ navigate: [] as unknown[][], onSuccess: null as null | ((me: unknown) => void) }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-router-dom', () => ({
  useLocation: () => ({ state: { from: { pathname: '/admin/clusters', search: '?cluster=c1', hash: '#stores' } } }),
  useNavigate: () => (...args: unknown[]) => { seen.navigate.push(args) },
  useSearchParams: () => [new URLSearchParams()],
}))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // setup is done: the page after sign-in is the one asked for
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryKey[0] === 'oidc-config' ? { enabled: false, password_login: 'on', registration: false } : { configured: true },
    isFetching: false,
  }),
  useMutation: (o: { onSuccess?: (me: unknown) => void; mutationFn: () => Promise<unknown> }) => {
    if (o.onSuccess && o.mutationFn.toString().includes('login')) seen.onSuccess = o.onSuccess
    return { mutate: () => {}, isPending: false, isError: false, error: null }
  },
  useQueryClient: () => ({ clear: () => {}, setQueryData: () => {} }),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, o?: { defaultValue?: string }) => o?.defaultValue ?? _k }) }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/services/auth', () => ({
  clearRedirectAfterLogin: () => {},
  clearSessionEndedNotice: () => {},
  getRedirectAfterLogin: () => null,
  sessionEndedNotice: () => false,
}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ forgetCluster: () => {} }) }))
vi.mock('@/components/login/LoginHero', () => ({ LoginHero: () => null }))

import Login from './Login'

afterEach(() => { fakeUnmount(); seen.navigate = []; seen.onSuccess = null })

describe('leaving the sign-in page', () => {
  it('replaces the /login entry with the page that was asked for', () => {
    fakeRender(() => Login())
    expect(seen.onSuccess, 'the sign-in success handler').toBeTruthy()
    seen.onSuccess?.({ id: 'u1' })
    expect(seen.navigate).toEqual([['/admin/clusters?cluster=c1#stores', { replace: true }]])
  })
})
