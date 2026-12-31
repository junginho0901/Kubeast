// The server asks again who a person is before an API key is made or an MCP client is allowed, when they proved it too
// long ago (403 recent_sign_in_required). This is what the screens do with that: which answer asks, what a
// confirmation's answer says, and what is kept while the person is away at the identity provider.

import { formatTime } from '@/utils/time'

export interface RecentSignInRefusal {
  ways: ('password' | 'oidc')[]
  needsNewSignIn: boolean
}

interface Answer {
  response?: { status?: unknown; data?: Record<string, unknown> }
}

/** The refusal in a failed request, null for any other failure. */
export function recentSignInRefusal(error: unknown): RecentSignInRefusal | null {
  const res = (error as Answer | null | undefined)?.response
  if (res?.status !== 403 || res.data?.reason !== 'recent_sign_in_required') return null
  const ways = Array.isArray(res.data.ways) ? res.data.ways : []
  return {
    ways: ways.filter((w): w is 'password' | 'oidc' => w === 'password' || w === 'oidc'),
    needsNewSignIn: res.data.needs_new_sign_in === true,
  }
}

/** What to do with a failed request: ask who the person is, once; a request sent again after that shows its failure. */
export function afterRefusal(error: unknown, sentAgain: boolean): RecentSignInRefusal | null {
  return sentAgain ? null : recentSignInRefusal(error)
}

export type ConfirmFailure =
  | { kind: 'mismatch'; left: number | null }
  | { kind: 'ended' }
  | { kind: 'closed'; retryAt: string; reopensBySignIn: boolean }
  | { kind: 'unavailable' }
  // a server of the release before answers 404 while the upgrade runs
  | { kind: 'upgrading' }
  | { kind: 'other'; reason: string }

export function confirmFailure(status: number, body: Record<string, unknown>): ConfirmFailure {
  if (status === 404) return { kind: 'upgrading' }
  switch (body.reason) {
    case 'password_mismatch':
      return { kind: 'mismatch', left: typeof body.attempts_left === 'number' ? body.attempts_left : null }
    case 'sign_in_ended':
    case 'sign_in_again':
      return { kind: 'ended' }
    case 'password_confirm_closed':
      return { kind: 'closed', retryAt: String(body.retry_at ?? ''), reopensBySignIn: body.reopens_by_sign_in === true }
    case 'password_confirm_unavailable':
      return { kind: 'unavailable' }
  }
  return { kind: 'other', reason: typeof body.detail === 'string' && body.detail ? body.detail : String(status || '') }
}

export type Words = (key: string, fallback: string, opts?: Record<string, unknown>) => string

export function confirmFailureText(failure: ConfirmFailure, tr: Words): string {
  switch (failure.kind) {
    case 'mismatch':
      return failure.left === null
        ? tr('identityConfirm.wrong', 'Wrong password.')
        : tr('identityConfirm.mismatch', 'Wrong password. Tries left for this sign-in: {{left}}', { left: failure.left })
    case 'closed': {
      const until = tr('identityConfirm.closed', 'Too many wrong passwords. Your password is not checked until {{time}}.', { time: formatTime(failure.retryAt) })
      return failure.reopensBySignIn
        ? `${until} ${tr('identityConfirm.reopen', 'To open it now, log out and sign in with your password. Finish your work before logging out.')}`
        : until
    }
    case 'unavailable':
      return tr('identityConfirm.unavailable', 'This account cannot confirm with a password.')
    case 'upgrading':
      return tr('identityConfirm.upgrading', 'Kubeast is being upgraded. Try again in a moment.')
    case 'ended':
      return tr('identityConfirm.ended', 'This sign-in has ended. Sign in again.')
    case 'other':
      // no answer at all (the connection dropped) leaves no reason to name
      return failure.reason
        ? tr('identityConfirm.failed', 'Not confirmed: {{reason}}', { reason: failure.reason })
        : tr('identityConfirm.noAnswer', 'Not confirmed. Try again in a moment.')
  }
}

const KEPT_KEY = 'kubeast:reauth-kept'
const RETURN_KEY = 'kubeast:reauth-return'

/** Keeps what the person chose while they are at the identity provider. Never a password or another secret. */
export function keepForReauth(person: string, kind: string, values: Record<string, unknown>): void {
  if (!person) return
  try {
    window.sessionStorage.setItem(KEPT_KEY, JSON.stringify({ person, kind, values }))
  } catch {
    // storage off: the person chooses again
  }
}

/** What keepForReauth kept of this kind, once: null when it is none or another person's, which is dropped. */
export function takeKept(person: string, kind: string): Record<string, unknown> | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEPT_KEY) ?? 'null') as { person?: unknown; kind?: unknown; values?: unknown } | null
    if (!kept || !person || kept.kind !== kind) return null
    window.sessionStorage.removeItem(KEPT_KEY)
    return kept.person === person && kept.values && typeof kept.values === 'object' ? (kept.values as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function keepReauthReturn(path: string): void {
  try {
    window.sessionStorage.setItem(RETURN_KEY, path)
  } catch {
    // storage off: /reauth goes to /
  }
}

/** `path` when it is a path of this site, else "/". */
export function sitePath(path: string | null | undefined): string {
  if (!path || !path.startsWith('/')) return '/'
  try {
    const at = new URL(path, 'http://site.invalid')
    const to = `${at.pathname}${at.search}${at.hash}`
    if (at.host !== 'site.invalid' || to.startsWith('//') || at.pathname === '/reauth') return '/'
    return to
  } catch {
    return '/'
  }
}

/** Where /reauth goes on to: the kept path, a path of this site only. */
export function reauthReturn(): string {
  try {
    return sitePath(window.sessionStorage.getItem(RETURN_KEY))
  } catch {
    return '/'
  }
}

export const REAUTH_LOGIN_HREF = '/api/v1/auth/oidc/login?reauth=1&next=/reauth'

// The server drops a longer return address (it would not fit the state cookie).
const MAX_NEXT_BYTES = 2000

/** The `next` of a single sign-on link to `path`: a long path is kept in the tab and /reauth goes on to it. */
export function ssoNext(path: string): string {
  if (new TextEncoder().encode(path).length <= MAX_NEXT_BYTES) return path
  keepReauthReturn(path)
  return '/reauth'
}
