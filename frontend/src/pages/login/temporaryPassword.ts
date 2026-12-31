import { passwordRuleText, type PasswordRule } from '@/utils/passwordRule'

// A temporary password (an administrator's reset, a creation that asks for a change, the built-in admin's first
// sign-in) opens no session: POST /auth/login answers 403 password_change_required, and the same request with
// new_password stores the person's own and signs in. The page keeps the temporary password typed in the first step in
// memory only, to send it again with the new one.

export type Tr = (key: string, fallback: string, options?: Record<string, unknown>) => string

export interface PasswordStep {
  expiresAt: string | null
  /** The minimum length the server's rules apply. */
  minLength: number
}

type Answer = { response?: { status?: number; data?: PasswordRule & { detail?: unknown; expires_at?: unknown; min_length?: unknown } } }

const answerOf = (error: unknown) => (error && typeof error === 'object' ? (error as Answer).response : undefined)

/** auth-service's default minimum (auth.passwordMinLength), for an answer that names none. */
const DEFAULT_MIN_LENGTH = 12

/** What the first step says in place of the usual failure after a failed request. */
export type FirstStepNotice = 'expired' | 'maybe_saved' | null

/**
 * What a failed sign-in request does to the page, by the step that sent it:
 * - open_step: the right temporary password; the new password's step opens.
 * - first_step: the first step shows, with its notice; counts says whether the lockout hint counts it.
 * - stay: the new password's step stays and says why (newPasswordErrorText).
 */
export type SignInFailure =
  | { kind: 'open_step'; step: PasswordStep }
  | { kind: 'first_step'; notice: FirstStepNotice; counts: boolean }
  | { kind: 'stay' }

export function signInFailure(sent: 'first' | 'new_password', error: unknown): SignInFailure {
  const res = answerOf(error)
  const code = res?.data?.code
  if (res?.status === 403 && code === 'password_change_required') {
    const end = res.data?.expires_at
    const min = res.data?.min_length
    return {
      kind: 'open_step',
      step: {
        expiresAt: typeof end === 'string' && end ? end : null,
        minLength: typeof min === 'number' && Number.isInteger(min) && min > 0 ? min : DEFAULT_MIN_LENGTH,
      },
    }
  }
  // The right password, past its time: no failure the lockout hint counts.
  if (res?.status === 403 && code === 'temporary_password_expired') return { kind: 'first_step', notice: 'expired', counts: false }
  if (sent === 'first') return { kind: 'first_step', notice: null, counts: true }
  // The temporary password signs in no more (reset again, the account locked).
  if (res?.status === 401) return { kind: 'first_step', notice: null, counts: true }
  if (code === 'password_not_stored') return { kind: 'stay' }
  // The server failed after the new password may have been stored, or no answer came: the first step says to try it.
  if (res?.status === undefined || res.status >= 500) return { kind: 'first_step', notice: 'maybe_saved', counts: false }
  return { kind: 'stay' }
}

/** What the page refuses before sending: two fields that differ, or the temporary password again. */
export function newPasswordProblem(newPassword: string, confirm: string, temporary: string): 'mismatch' | 'same' | null {
  if (newPassword !== confirm) return 'mismatch'
  if (newPassword === temporary) return 'same'
  return null
}

/** The line under the new password's fields: the page's own check first, then the server's refusal of the last try. */
export function newPasswordErrorText(tr: Tr, problem: 'mismatch' | 'same' | null, error: unknown): string | null {
  if (problem === 'mismatch') return tr('login.newPassword.mismatch', 'The two new passwords differ.')
  const same = () => tr('login.newPassword.same', 'Choose a password other than the temporary one.')
  if (problem === 'same') return same()
  const res = answerOf(error)
  // the answer that opened the step is no refusal of a new password
  if (!error || res?.data?.code === 'password_change_required') return null
  const code = res?.data?.code
  const detail = typeof res?.data?.detail === 'string' ? res.data.detail : ''
  if (code === 'password_unchanged') return same()
  if (code?.startsWith('password_') && res?.status === 400) return passwordRuleText(res.data, detail, tr)
  // A 400 with no code is a server from before this release, during a rolling upgrade: it refuses new_password.
  if (res?.status === 400 && !code) return tr('login.newPassword.rolling', 'Kubeast is being upgraded. Try again in a few minutes.')
  return tr('login.newPassword.notSaved', 'The new password was not saved. Try again.')
}

/** The sign-in request: new_password only in the second step. */
export function signInBody(email: string, password: string, newPassword?: string): { email: string; password: string; new_password?: string } {
  return newPassword ? { email, password, new_password: newPassword } : { email, password }
}
