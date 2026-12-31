import { useEffect, useCallback, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/services/api'
import { clearRedirectAfterLogin, clearSessionEndedNotice, getRedirectAfterLogin, sessionEndedNotice } from '@/services/auth'
import { useCluster } from '@/contexts/ClusterContext'
import { KeyRound, Lock, UserPlus } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { LinkButton } from '@/components/ui/LinkButton'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { LoginHero } from '@/components/login/LoginHero'
import { LOGIN_WORDS } from '@/components/login/features'
import { USER_NAME_MAX } from '@/utils/nameLimits'
import { signUpRefusalText } from '@/utils/passwordRule'
import BrandIcon from '@/components/BrandIcon'
import { NewPasswordStep } from './login/NewPasswordStep'
import { newPasswordErrorText, newPasswordProblem, signInBody, signInFailure, type FirstStepNotice, type PasswordStep } from './login/temporaryPassword'
import { Divider } from '@/components/ui/Divider'
import { ssoNext } from '@/services/identityConfirm'
import { SSO_ERROR_KEYS } from '@/utils/ssoErrors'

type Mode = 'login' | 'register'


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
  const { data: oidc, isError: oidcUnread, refetch: readOidcAgain } = useQuery({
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
  // The second step of a temporary password; the first step's password stays in memory to be sent with the new one.
  const [passwordStep, setPasswordStep] = useState<PasswordStep | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('')
  const [problem, setProblem] = useState<'mismatch' | 'same' | null>(null)
  const [notice, setNotice] = useState<FirstStepNotice>(null)
  const leavePasswordStep = () => {
    setPasswordStep(null)
    setNewPassword('')
    setNewPasswordConfirm('')
    setProblem(null)
  }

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
  // a long address (an MCP consent's) stays in the tab, where /reauth finds it
  const ssoHref = useMemo(() => ssoNext(redirectTo), [redirectTo])

  const loginMutation = useMutation({
    // Login sets the HttpOnly session cookie; the identity the app runs on
    // (with the permission matrix) is then read back from GET /auth/me.
    mutationFn: async () => {
      await api.login(signInBody(email, password, passwordStep ? newPassword : undefined))
      return api.me()
    },
    onError: (error) => {
      const failure = signInFailure(passwordStep ? 'new_password' : 'first', error)
      if (failure.kind === 'open_step') {
        setNotice(null)
        setPasswordStep(failure.step)
      } else if (failure.kind === 'first_step') {
        leavePasswordStep()
        setNotice(failure.notice)
        if (failure.counts) setFailCount((n) => n + 1)
      }
    },
    onSuccess: (me) => {
      setFailCount(0)
      leavePasswordStep()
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
        setFormError(tr('login.errors.passwordMismatch', 'The passwords differ. Type the same one twice.'))
        return
      }
      registerMutation.mutate()
      return
    }

    if (passwordStep) {
      const found = newPasswordProblem(newPassword, newPasswordConfirm, password)
      setProblem(found)
      if (found) return
    }
    setNotice(null)
    loginMutation.mutate()
  }

  return (
    // overflow-clip: the hero's names come in from past the window's edges, without scroll bars.
    // The ground is the chosen mode's (ui-theme.css .seed-auth); the navy and its glows below are covered by it.
    <div className="seed-auth min-h-screen overflow-clip bg-[#020617]">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(37,99,235,0.18),rgba(2,6,23,0))]" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom,rgba(34,211,238,0.12),rgba(2,6,23,0))]" />
      </div>

      <div className="relative mx-auto flex min-h-screen w-[min(92vw,1440px)] items-center px-6 py-12 md:py-16">
        <div className="grid w-full grid-cols-1 items-center gap-10 md:gap-14 md:grid-cols-[1.15fr_0.85fr]">
          <div className="space-y-6">
            {/* z-10 here and on the sign-in box: the hero's dots pass behind them on their way in */}
            <div className="relative z-10 inline-flex items-center gap-2 rounded-full border border-stroke-neutral-faint bg-bg-layer-basement/40 px-3 py-1 text-xs text-fg-neutral-muted">
              <div className="h-2 w-2 rounded-full bg-bg-brand-solid-muted" />
              {tr('login.badge', 'Operate Kubernetes faster')}
            </div>

            <div className="relative z-10 space-y-3">
              <h1 className="flex items-center gap-4 text-[clamp(2.25rem,4vw,3.75rem)] font-bold tracking-tight text-white">
                <BrandIcon className="h-[1.1em] w-[1.1em]" data-testid="brand-logo" />
                Kubeast
              </h1>
            </div>

            {/* Wide screens: the icon as particles with the features around it; narrow ones: the names only. */}
            <div className="hidden md:block">
              <LoginHero />
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-fg-neutral-muted md:hidden">
              {LOGIN_WORDS.map((f) => (
                <li key={f.id}>{f.text}</li>
              ))}
            </ul>
          </div>

          <div className="relative z-10 w-full">
            {registered ? (
              <div className="mx-auto w-full max-w-[clamp(420px,34vw,560px)] rounded-3xl border border-stroke-neutral-faint bg-bg-layer-basement/40 p-6 md:p-8 shadow-xl backdrop-blur-sm text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-bg-positive-weak border border-stroke-positive-solid/20">
                  <UserPlus className="h-7 w-7 text-fg-positive" />
                </div>
                <h2 className="mt-5 text-xl font-semibold text-white">
                  {tr('login.registered.title', 'Account created')}
                </h2>
                <p className="mt-3 text-sm text-fg-neutral-muted leading-relaxed">
                  {tr('login.registered.description', 'Your account has been created. An administrator needs to approve your account before you can sign in.')}
                </p>
                <ActionButton
                  variant="brandSolid"
                  size="large"
                  onClick={() => {
                    setRegistered(false)
                    setMode('login')
                  }}
                  className="mt-6"
                >
                  {tr('login.registered.backToLogin', 'Back to sign in')}
                </ActionButton>
              </div>
            ) : (
            <div className="mx-auto w-full max-w-[clamp(420px,34vw,560px)] rounded-3xl border border-stroke-neutral-faint bg-bg-layer-basement/40 p-6 md:p-8 shadow-xl backdrop-blur-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {mode === 'login' ? (
                    <Lock className="h-5 w-5 text-fg-brand" />
                  ) : (
                    <UserPlus className="h-5 w-5 text-fg-brand" />
                  )}
                  <h2 className="text-lg md:text-xl font-semibold text-white">
                    {mode === 'login'
                      ? tr('login.form.loginTitle', 'Sign in')
                      : tr('login.form.registerTitle', 'Create account')}
                  </h2>
                </div>

                {passwordFormShown && registrationOpen && (
                  <LinkButton
                    tone="neutral"
                    size="sm"
                    onClick={() => setMode((m) => (m === 'login' ? 'register' : 'login'))}
                    className="inline-flex min-h-6 items-center"
                  >
                    {mode === 'login'
                      ? tr('login.form.switchToRegister', 'Create account')
                      : tr('login.form.switchToLogin', 'Sign in')}
                  </LinkButton>
                )}
              </div>

              <p className="mt-2 text-sm md:text-base text-fg-neutral-muted" data-testid="login-subtitle">
                {mode === 'login'
                  ? tr('login.form.loginSubtitle', 'Sign in to access the service.')
                  : tr('login.form.registerSubtitle', 'Create a new account. An administrator needs to approve your account before you can access the service.')}
              </p>

              {sessionEnded && mode === 'login' && (
                <Callout tone="warning" className="mt-4" role="status" data-testid="login-session-ended">
                  {tr('login.sessionEnded', 'Your session ended: your account or access may have changed, or the session timed out. Sign in again.')}
                </Callout>
              )}

              {/* nobody is signed in yet: the reason of the failure is not shown */}
              {oidcUnread && !oidc && mode === 'login' && (
                <Callout tone="warning" className="mt-4" role="status" data-testid="sso-unread">
                  {tr('login.errors.ssoUnread', 'Could not check whether single sign-on is available.')}{' '}
                  <LinkButton tone="neutral" size="sm" onClick={() => void readOidcAgain()} className="inline-flex min-h-6 items-center" data-testid="sso-unread-retry">
                    {tr('common.retry', 'Retry')}
                  </LinkButton>
                </Callout>
              )}

              {/* why the sign-in that came back failed, also when the setting could not be read; only the words listed above */}
              {ssoError && (ssoEnabled || (oidcUnread && !oidc)) && mode === 'login' && (
                <Callout tone="critical" className="mt-5" aria-live="polite" data-testid="sso-error">
                  {SSO_ERROR_KEYS[ssoError]
                    ? tr(SSO_ERROR_KEYS[ssoError][0], SSO_ERROR_KEYS[ssoError][1])
                    : tr('login.errors.ssoFailed', 'Single sign-on failed. Try again.')}
                </Callout>
              )}

              {ssoEnabled && mode === 'login' && (
                <div className={`${ssoError ? 'mt-3' : 'mt-5'} space-y-3`}>
                  {/* A plain link: the server starts the redirect flow and sets the session cookie on return. */}
                  <LinkActionButton
                    variant="brandSolid"
                    href={`/api/v1/auth/oidc/login?next=${encodeURIComponent(ssoHref)}`}
                    data-testid="sso-login"
                    size="large"
                    className="w-full"
                    prefixIcon={<KeyRound className="h-4 w-4" />}
                  >
                    {tr('login.sso.button', 'Continue with {{name}}', { name: oidc?.display_name || 'SSO' })}
                  </LinkActionButton>
                  {passwordFormShown && (
                    <div className="flex items-center gap-3 text-xs text-fg-neutral-subtle">
                      <Divider aria-hidden="true" className="flex-1" />
                      {tr('login.sso.or', 'or sign in with a password')}
                      <Divider aria-hidden="true" className="flex-1" />
                    </div>
                  )}
                </div>
              )}

              {passwordFormShown && (
              <form className="mt-5 space-y-3" onSubmit={handleSubmit}>
                {mode === 'register' && (
                  <Field label={tr('login.form.name', 'Name')}>
                      {(ids) => (
                        <TextField
                          {...ids}
                          size="large"
                          className="w-full"
                          value={name}
                          maxLength={USER_NAME_MAX}
                          onChange={(e) => setName(e.target.value)}
                          placeholder={tr('login.form.namePlaceholder', 'Jane Doe')}
                          autoComplete="name"
                        />
                      )}
                    </Field>
                )}

                {mode === 'register' && (
                  <Select
                    size="large"
                    label={tr('login.form.team', 'Team')}
                    placeholder={tr('login.form.selectTeam', 'Select team')}
                    options={teamOptions.map((o) => ({ value: o.name, label: o.name }))}
                    value={team}
                    onChange={setTeam}
                  />
                )}

                {passwordStep && mode === 'login' ? (
                  <NewPasswordStep
                    tr={tr}
                    step={passwordStep}
                    newPassword={newPassword}
                    confirm={newPasswordConfirm}
                    onChangeNew={(v) => { setNewPassword(v); setProblem(null) }}
                    onChangeConfirm={(v) => { setNewPasswordConfirm(v); setProblem(null) }}
                    onBack={() => { leavePasswordStep(); loginMutation.reset() }}
                    busy={isBusy}
                    error={newPasswordErrorText(tr, problem, loginMutation.error)}
                  />
                ) : (
                <>
                <Field label={tr('login.form.email', 'Email')}>
                      {(ids) => (
                        <TextField
                          {...ids}
                          size="large"
                          className="w-full"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="user@example.com"
                          autoComplete="email"
                          inputMode="email"
                        />
                      )}
                    </Field>

                <Field label={tr('login.form.password', 'Password')}>
                      {(ids) => (
                        <TextField
                          {...ids}
                          size="large"
                          className="w-full"
                          type="password"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value)
                            setFormError(null)
                          }}
                          placeholder="••••••••"
                          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                        />
                      )}
                    </Field>

                {mode === 'register' && (
                  <Field label={tr('login.form.confirmPassword', 'Confirm password')}>
                      {(ids) => (
                        <TextField
                          {...ids}
                          size="large"
                          className="w-full"
                          type="password"
                          value={confirmPassword}
                          onChange={(e) => {
                            setConfirmPassword(e.target.value)
                            setFormError(null)
                          }}
                          placeholder="••••••••"
                          autoComplete="new-password"
                        />
                      )}
                    </Field>
                )}

                {(formError || notice || loginMutation.isError || registerMutation.isError) && (
                  <Callout tone="critical" aria-live="polite">
                    {formError ??
                      (mode === 'login' && notice === 'expired'
                        ? tr('login.errors.temporaryExpired', 'This temporary password has expired. Ask an administrator for a new one.')
                        : mode === 'login' && notice === 'maybe_saved'
                          ? tr('login.errors.maybeSaved', 'The new password may have been saved. Try signing in with it.')
                          : null) ??
                      (mode === 'login'
                        ? (String((loginMutation.error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail ?? '').startsWith('Sign-in token too large')
                          ? tr('login.errors.tokenTooLarge', 'Your roles differ across too many clusters to fit in a sign-in token. Ask an administrator to align them.')
                          : (loginMutation.error as { response?: { status?: number } } | null)?.response?.status === 401
                            ? tr('login.errors.badCredentials', 'Could not sign in. Check your email and password.')
                            : tr('login.errors.loginFailed', 'Could not sign in. Try again in a moment.'))
                        : (signUpRefusalText(registerMutation.error, tr) || tr('login.errors.registerFailed', 'Could not create the account. Try again in a moment.')))}
                    {mode === 'login' && loginMutation.isError && failCount >= 3 && (
                      <p className="mt-1 text-xs text-fg-critical-strong/80">
                        {tr('login.errors.lockoutHint', 'Repeated failures lock the account for a while. Check the password, then wait a few minutes before trying again.')}
                      </p>
                    )}
                  </Callout>
                )}

              <ActionButton
                type="submit"
                variant="brandSolid"
                size="large"
                loading={isBusy}
                disabled={
                  isBusy ||
                  !email.trim() ||
                  !password ||
                  (mode === 'register' && (!confirmPassword || password !== confirmPassword))
                }
                className="w-full"
              >
                {mode === 'login'
                  ? tr('login.form.submitLogin', 'Sign in')
                  : tr('login.form.submitRegister', 'Create account')}
              </ActionButton>
                </>
                )}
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
