import { useEffect, useCallback, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/services/api'
import { clearRedirectAfterLogin, clearSessionEndedNotice, getRedirectAfterLogin, sessionEndedNotice } from '@/services/auth'
import { useCluster } from '@/contexts/ClusterContext'
import { KeyRound, Lock, UserPlus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import CustomDropdown from '@/components/CustomDropdown'
import { LoginHero } from '@/components/login/LoginHero'
import { LOGIN_WORDS } from '@/components/login/features'
import { USER_NAME_MAX } from '@/utils/nameLimits'
import { signUpRefusalText } from '@/utils/passwordRule'

type Mode = 'login' | 'register'

// Error codes the OIDC callback sends back as /login?error=<code>. Anything
// else is reported generically; details stay in the server log and audit row.
const SSO_ERROR_KEYS: Record<string, [string, string]> = {
  oidc_account_conflict: ['login.errors.ssoAccountConflict', 'An account with this name already exists and signs in with its password. Ask an administrator.'],
  oidc_denied: ['login.errors.ssoDenied', 'Sign-in was cancelled or refused by the identity provider.'],
  oidc_domain: ['login.errors.ssoDomain', 'This email domain is not allowed to sign in.'],
  oidc_email_unverified: ['login.errors.ssoEmailUnverified', 'The identity provider has not verified this email address.'],
  oidc_email_invalid: ['login.errors.ssoEmailInvalid', 'This name cannot be used for an account: it may not contain a colon, a space or a control character.'],
  oidc_groups_overage: ['login.errors.ssoGroupsOverage', 'The identity provider did not put your groups in the sign-in token, as it does for a member of very many groups. Ask an administrator: the server log says what to change.'],
  oidc_no_email: ['login.errors.ssoNoEmail', 'The identity provider did not return an email address.'],
  oidc_role_missing: ['login.errors.ssoRoleMissing', 'The role this sign-in gives (auth.oidc.roleMapping or auth.oidc.defaultRole) does not exist. Ask an administrator: the server log names the role.'],
  token_too_large: ['login.errors.tokenTooLarge', 'Your roles differ across too many clusters to fit in a sign-in token. Ask an administrator to align them.'],
}

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { forgetCluster } = useCluster()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  const { data: setupStatus, isFetching: isFetchingSetup } = useQuery({
    queryKey: ['setup-status'],
    queryFn: api.getSetupStatus,
    staleTime: 0,
    refetchOnMount: 'always',
  })
  // A fresh install goes to the setup wizard only AFTER the bootstrap admin
  // signs in (see loginMutation.onSuccess) — the wizard endpoints are admin-only.

  const { data: teamOptions = [] } = useQuery({
    queryKey: ['organizations', 'team'],
    queryFn: () => api.listOrganizations('team'),
    staleTime: 60000,
  })

  // Single sign-on: shown when the server has an OpenID Connect provider
  // configured. The password form can be turned off (or kept for the local
  // admin only, which still renders the form).
  const { data: oidc } = useQuery({
    queryKey: ['oidc-config'],
    queryFn: api.oidcConfig,
    staleTime: 60000,
    retry: false,
  })
  const ssoEnabled = oidc?.enabled === true
  const passwordFormShown = (oidc?.password_login ?? 'on') !== 'off'
  // ALLOW_REGISTRATION off → the server answers 404 to /auth/register, so the
  // "Create account" switch is not offered at all (unknown = older server = keep it).
  const registrationOpen = oidc?.registration !== false
  const [searchParams] = useSearchParams()
  const ssoError = searchParams.get('error')

  const [mode, setMode] = useState<Mode>('login')
  const [name, setName] = useState('')
  const [team, setTeam] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  // Consecutive sign-in failures in this session. The server answers a locked
  // account with the same generic 401 as a wrong password (H13), so from the
  // third failure on, hint that the lockout may be the reason — client-side
  // only, nothing about the account leaves the server.
  const [failCount, setFailCount] = useState(0)
  // Shown once: the session of a browser that was signed in ended without signing out.
  const [sessionEnded] = useState(sessionEndedNotice)
  useEffect(() => clearSessionEndedNotice(), [])
  const [registered, setRegistered] = useState(false)

  // With `person`, a page that was another person's is left out; the single sign-on link is made before anyone is
  // known (RequireAuth judges it on the way back).
  const redirectFor = useCallback((person?: string) => {
    const state = location.state as any
    // The whole location: a shared link's ?cluster= and ?detail= come back with it, as on a session expiry.
    const from = state?.from?.pathname ? `${state.from.pathname}${state.from.search ?? ''}${state.from.hash ?? ''}` : ''
    if (from) return person && state.owner && state.owner !== person ? '/' : from
    return getRedirectAfterLogin(person) || '/'
  }, [location.state])
  const redirectTo = useMemo(() => redirectFor(), [redirectFor])

  const loginMutation = useMutation({
    // Login sets the HttpOnly session cookie; the identity the app runs on
    // (with the permission matrix) is then read back from GET /auth/me.
    mutationFn: async () => {
      await api.login({ email, password })
      return api.me()
    },
    onError: () => setFailCount((n) => n + 1),
    onSuccess: (me) => {
      setFailCount(0)
      const to = redirectFor(me.id)
      clearRedirectAfterLogin()
      // Start the new user with a clean slate: drop the previous session's
      // cluster selection (this tab's and the stored one; other tabs keep theirs)
      // and every cached query so a different user never sees
      // the prior user's selected cluster, its (now unauthorized) data, or
      // permission-derived UI. Re-seed identity from this login's response.
      forgetCluster()
      queryClient.clear()
      queryClient.setQueryData(['me'], me)
      const needsSetup = setupStatus && !setupStatus.configured && !isFetchingSetup
      navigate(needsSetup ? '/setup' : to, { replace: true })
    },
  })

  const registerMutation = useMutation({
    mutationFn: () => api.register({ name, email, password, team }),
    onSuccess: () => {
      setRegistered(true)
    },
  })

  const isBusy = loginMutation.isPending || registerMutation.isPending

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (isBusy) return
    setFormError(null)

    if (mode === 'register') {
      if (password !== confirmPassword) {
        setFormError(tr('login.errors.passwordMismatch', 'Passwords do not match.'))
        return
      }
      registerMutation.mutate()
      return
    }

    loginMutation.mutate()
  }

  return (
    // overflow-clip: the hero's names come in from past the window's edges, without scroll bars.
    // The navy ground is the brand's (the site has the same), not the console's grey slate.
    <div data-color-mode="default" className="min-h-screen overflow-clip bg-[#020617]">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(37,99,235,0.18),rgba(2,6,23,0))]" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom,rgba(34,211,238,0.12),rgba(2,6,23,0))]" />
      </div>

      <div className="relative mx-auto flex min-h-screen w-[min(92vw,1440px)] items-center px-6 py-12 lg:py-16">
        <div className="grid w-full grid-cols-1 items-center gap-10 lg:gap-14 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="space-y-6">
            {/* z-10 here and on the sign-in box: the hero's dots pass behind them on their way in */}
            <div className="relative z-10 inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/40 px-3 py-1 text-xs text-slate-300">
              <div className="h-2 w-2 rounded-full bg-primary-500" />
              {tr('login.badge', 'Operate Kubernetes faster')}
            </div>

            <div className="relative z-10 space-y-3">
              <h1 className="flex items-center gap-4 text-[clamp(2.25rem,4vw,3.75rem)] font-bold tracking-tight text-white">
                <img src="/icon.svg" alt="" className="h-[1.1em] w-[1.1em]" data-testid="brand-logo" />
                Kubeast
              </h1>
            </div>

            {/* Wide screens: the icon as particles with the features around it; narrow ones: the names only. */}
            <div className="hidden md:block">
              <LoginHero />
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-slate-400 md:hidden">
              {LOGIN_WORDS.map((f) => (
                <li key={f.id}>{f.text}</li>
              ))}
            </ul>
          </div>

          <div className="relative z-10 w-full">
            {registered ? (
              <div className="mx-auto w-full max-w-[clamp(420px,34vw,560px)] rounded-3xl border border-slate-800 bg-slate-900/40 p-6 lg:p-8 shadow-xl backdrop-blur-sm text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-green-500/10 border border-green-500/20">
                  <UserPlus className="h-7 w-7 text-green-400" />
                </div>
                <h2 className="mt-5 text-xl font-semibold text-white">
                  {tr('login.registered.title', 'Account created')}
                </h2>
                <p className="mt-3 text-sm text-slate-400 leading-relaxed">
                  {tr('login.registered.description', 'Your account has been created. An administrator needs to approve your account before you can sign in.')}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setRegistered(false)
                    setMode('login')
                  }}
                  className="mt-6 rounded-full bg-primary-600 px-6 py-2.5 text-sm font-medium text-white hover:bg-primary-700"
                >
                  {tr('login.registered.backToLogin', 'Back to sign in')}
                </button>
              </div>
            ) : (
            <div className="mx-auto w-full max-w-[clamp(420px,34vw,560px)] rounded-3xl border border-slate-800 bg-slate-900/40 p-6 lg:p-8 shadow-xl backdrop-blur-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {mode === 'login' ? (
                    <Lock className="h-5 w-5 text-primary-400" />
                  ) : (
                    <UserPlus className="h-5 w-5 text-primary-400" />
                  )}
                  <h2 className="text-lg lg:text-xl font-semibold text-white">
                    {mode === 'login'
                      ? tr('login.form.loginTitle', 'Sign in')
                      : tr('login.form.registerTitle', 'Create account')}
                  </h2>
                </div>

                {passwordFormShown && registrationOpen && (
                  <button
                    type="button"
                    onClick={() => setMode((m) => (m === 'login' ? 'register' : 'login'))}
                    className="text-sm lg:text-base text-slate-300 hover:text-white"
                  >
                    {mode === 'login'
                      ? tr('login.form.switchToRegister', 'Create account')
                      : tr('login.form.switchToLogin', 'Sign in')}
                  </button>
                )}
              </div>

              <p className="mt-2 text-sm lg:text-base text-slate-400" data-testid="login-subtitle">
                {mode === 'login'
                  ? tr('login.form.loginSubtitle', 'Sign in to access the service.')
                  : tr('login.form.registerSubtitle', 'Create a new account. An administrator needs to approve your account before you can access the service.')}
              </p>

              {sessionEnded && mode === 'login' && (
                <div className="mt-4 rounded-lg border border-amber-700/50 bg-amber-900/20 px-3 py-2 text-sm text-amber-100" role="status" data-testid="login-session-ended">
                  {tr('login.sessionEnded', 'Your session ended: your account or access may have changed, or the session timed out. Sign in again.')}
                </div>
              )}

              {ssoEnabled && mode === 'login' && (
                <div className="mt-5 space-y-3">
                  {ssoError && (
                    <div className="rounded-lg border border-red-900/40 bg-red-950/30 px-3 py-2 text-sm text-red-200" aria-live="polite" data-testid="sso-error">
                      {SSO_ERROR_KEYS[ssoError]
                        ? tr(SSO_ERROR_KEYS[ssoError][0], SSO_ERROR_KEYS[ssoError][1])
                        : tr('login.errors.ssoFailed', 'Single sign-on failed. Please try again.')}
                    </div>
                  )}
                  {/* A plain link: the server starts the redirect flow and sets the session cookie on return. */}
                  <a
                    href={`/api/v1/auth/oidc/login?next=${encodeURIComponent(redirectTo)}`}
                    data-testid="sso-login"
                    className="flex w-full items-center justify-center gap-2 rounded-full bg-primary-600 px-4 py-2.5 lg:py-3 text-sm lg:text-base font-medium text-white hover:bg-primary-700"
                  >
                    <KeyRound className="h-4 w-4" />
                    {tr('login.sso.button', 'Continue with {{name}}', { name: oidc?.display_name || 'SSO' })}
                  </a>
                  {passwordFormShown && (
                    <div className="flex items-center gap-3 text-xs text-slate-500">
                      <div className="h-px flex-1 bg-slate-800" />
                      {tr('login.sso.or', 'or sign in with a password')}
                      <div className="h-px flex-1 bg-slate-800" />
                    </div>
                  )}
                </div>
              )}

              {passwordFormShown && (
              <form className="mt-5 space-y-3" onSubmit={handleSubmit}>
                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      {tr('login.form.name', 'Name')}
                    </label>
                    <input
                      value={name}
                      maxLength={USER_NAME_MAX}
                      onChange={(e) => setName(e.target.value)}
                      className="login-field w-full rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 lg:py-2.5 text-sm lg:text-base text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-600"
                      placeholder={tr('login.form.namePlaceholder', 'Jane Doe')}
                      autoComplete="name"
                    />
                  </div>
                )}

                {mode === 'register' && (
                  <CustomDropdown
                    label={tr('login.form.team', 'Team')}
                    placeholder={tr('login.form.selectTeam', 'Select team')}
                    options={teamOptions.map((o) => ({ value: o.name, label: o.name }))}
                    value={team}
                    onChange={setTeam}
                  />
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    {tr('login.form.email', 'Email')}
                  </label>
                  <input
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="login-field w-full rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 lg:py-2.5 text-sm lg:text-base text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-600"
                    placeholder="user@example.com"
                    autoComplete="email"
                    inputMode="email"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    {tr('login.form.password', 'Password')}
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      setFormError(null)
                    }}
                    className="login-field w-full rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 lg:py-2.5 text-sm lg:text-base text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-600"
                    placeholder="••••••••"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  />
                </div>

                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      {tr('login.form.confirmPassword', 'Confirm password')}
                    </label>
                    <input
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value)
                        setFormError(null)
                      }}
                      className="login-field w-full rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 lg:py-2.5 text-sm lg:text-base text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-600"
                      placeholder="••••••••"
                      autoComplete="new-password"
                    />
                  </div>
                )}

                {(formError || loginMutation.isError || registerMutation.isError) && (
                  <div className="rounded-lg border border-red-900/40 bg-red-950/30 px-3 py-2 text-sm text-red-200" aria-live="polite">
                    {formError ??
                      (mode === 'login'
                        ? (String((loginMutation.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail ?? '').startsWith('Sign-in token too large')
                          ? tr('login.errors.tokenTooLarge', 'Your roles differ across too many clusters to fit in a sign-in token. Ask an administrator to align them.')
                          : tr('login.errors.loginFailed', 'Failed to sign in.'))
                        : (signUpRefusalText(registerMutation.error, tr) || tr('login.errors.registerFailed', 'Failed to create account.')))}
                    {mode === 'login' && loginMutation.isError && failCount >= 3 && (
                      <p className="mt-1 text-xs text-red-200/80">
                        {tr('login.errors.lockoutHint', 'Repeated failures lock the account for a while. Check the password, then wait a few minutes before trying again.')}
                      </p>
                    )}
                  </div>
                )}

              <button
                type="submit"
                disabled={
                  isBusy ||
                  !email.trim() ||
                  !password ||
                  (mode === 'register' && (!confirmPassword || password !== confirmPassword))
                }
                className="w-full rounded-full bg-primary-600 px-4 py-2.5 lg:py-3 text-sm lg:text-base font-medium text-white hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isBusy
                  ? tr('login.form.processing', 'Processing...')
                  : mode === 'login'
                    ? tr('login.form.submitLogin', 'Sign in')
                    : tr('login.form.submitRegister', 'Create account')}
              </button>
            </form>
              )}
          </div>
            )}

          </div>
        </div>
      </div>
    </div>
  )
}
