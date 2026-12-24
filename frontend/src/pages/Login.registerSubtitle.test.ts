import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'
import { LinkButton } from '@/components/ui/LinkButton'

// The sign-up form said "Create a new account and sign in.", while every account it makes waits for an administrator
// (auth-service gives it the Pending role), as the notice after it and the waiting page say. The line under its title
// ends as the waiting page does, in each language.

const i18n = i18next.createInstance()
const ui = vi.hoisted(() => ({ lang: 'en' }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-router-dom', () => ({
  useLocation: () => ({ state: null }),
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams()],
}))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // the password form with "Create account" offered, no single sign-on
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryKey[0] === 'oidc-config' ? { enabled: false, password_login: 'on', registration: true } : undefined,
    isFetching: false,
  }),
  useMutation: () => ({ mutate: () => {}, isPending: false, isError: false, error: null }),
  useQueryClient: () => ({ clear: () => {}, setQueryData: () => {} }),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => i18n.getFixedT(ui.lang)(key, options as never) }),
}))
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

beforeAll(async () => {
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  ui.lang = 'en'
})
afterEach(() => fakeUnmount())

const CATALOGS = [['en', en], ['ko', ko]] as const
const page = () => fakeRender(() => Login())
const subtitle = () => {
  const found = elementsOf(page(), (p) => p['data-testid'] === 'login-subtitle')
  expect(found, 'the line under the title').toHaveLength(1)
  return textsOf(found[0]).join('')
}
const openSignUp = () => {
  const found = elementsOf(page(), (p, type) => type === LinkButton && textsOf(p.children).join('') === 'Create account')
  expect(found, 'the switch to the sign-up form').toHaveLength(1)
  ;(found[0].props.onClick as () => void)()
}
const lastSentence = (text: string) => text.slice(text.lastIndexOf('. ') + 2)

describe('Login: the line under the title', () => {
  it('on the sign-in form says what signing in gives, as before', () => {
    expect(subtitle()).toBe('Sign in to access the service.')
    ui.lang = 'ko'
    expect(subtitle()).toBe(ko.login.form.loginSubtitle)
  })

  it('on the sign-up form says an administrator approves the account first, as the waiting page does, in each language', () => {
    openSignUp()
    expect(subtitle()).toBe('Create a new account. An administrator needs to approve your account before you can access the service.')
    for (const [lang, catalog] of CATALOGS) {
      ui.lang = lang
      const line = subtitle()
      expect(line, lang).toBe(catalog.login.form.registerSubtitle)
      expect(lastSentence(line), lang).toBe(lastSentence(catalog.pending.description))
    }
  })

  it("keeps the page's English default the catalog's", () => {
    const src = readFileSync('src/pages/Login.tsx', 'utf8')
    const written = src.match(/tr\('login\.form\.registerSubtitle', '((?:[^'\\]|\\.)*)'\)/)
    expect(written?.[1]).toBe(en.login.form.registerSubtitle)
  })

  // The line holds only while no sign-up skips the approval: one that did would need a line of its own.
  it('matches auth-service, which gives every self sign-up the Pending role', () => {
    const go = readFileSync('../services/auth-service-go/internal/handler/auth_user.go', 'utf8')
    const register = go.slice(go.indexOf('func (h *AuthHandler) Register('), go.indexOf('func (h *AuthHandler) Login('))
    expect(register).toContain('h.repo.GetRoleByName(r.Context(), "Pending")')
    expect(register).toMatch(/RoleID:\s+pendingRole\.ID,/)
  })
})
