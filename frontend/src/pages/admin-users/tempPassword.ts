import type { Member } from '@/services/api'
import { formatTime } from '@/utils/time'

// Temporary passwords on the Users screen: the list's mark and the reset window's sentences.

/** The "ask for a new password" box of both creation forms starts ticked (the API's own default is off). */
export const MUST_CHANGE_BY_DEFAULT = true

type Tr = (key: string, fallback: string, options?: Record<string, unknown>) => string

type TempPasswordFields = Pick<Member, 'must_change_password' | 'temp_password_expires_at' | 'temp_password_expired'>

/** The mark beside the name, with its end on hover; whether it ran out is the server's clock's answer. */
export function tempPasswordBadge(tr: Tr, user: TempPasswordFields): { text: string; title: string; expired: boolean } | null {
  if (!user.must_change_password) return null
  const end = user.temp_password_expires_at
  const title = end
    ? tr('adminUsers.tempPassword.until', 'Signs in until {{time}}, then an administrator resets it again.', { time: formatTime(end) })
    : tr('adminUsers.tempPassword.noLimit', 'No time limit.')
  return user.temp_password_expired
    ? { text: tr('adminUsers.tempPassword.expired', 'Temporary password expired'), title, expired: true }
    : { text: tr('adminUsers.tempPassword.badge', 'Temporary password'), title, expired: false }
}

/** What the reset window says of the password it shows. */
export function resetResultNotice(tr: Tr, expiresAt: string | null | undefined): string {
  return expiresAt
    ? tr('adminUsers.resetResult.mustChangeUntil', 'Signing in with this password asks for a new one. It signs in until {{time}}.', { time: formatTime(expiresAt) })
    : tr('adminUsers.resetResult.mustChangeNoLimit', 'Signing in with this password asks for a new one. It has no time limit.')
}

/** While the built-in admin is off: who can still get in, for a person to judge; null when the server did not count. */
export function adminsLeftNotice(tr: Tr, remaining: number | undefined, latestSSOLogin: string | null | undefined): string | null {
  if (remaining === undefined) return null
  const left = tr('adminUsers.resetResult.adminsLeft', 'Admins with every permission who can still sign in: {{n}}.', { n: remaining })
  return latestSSOLogin
    ? `${left} ${tr('adminUsers.resetResult.latestSSO', 'Latest single sign-on by one of them: {{time}}.', { time: formatTime(latestSSOLogin) })}`
    : left
}
