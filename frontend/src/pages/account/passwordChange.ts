// Change password (auth-service ChangePassword): a wrong current password is a 403 with the reason `password_mismatch`,
// which the window says under that field. A refusal of the field is never a 401: the console reads a 401 as the sign-in
// being over.

/** Whether the server refused the change because the current password is wrong; any other failure is shown with its
 * reason above the form. */
export function wrongCurrentPassword(error: unknown): boolean {
  const res = (error as { response?: { status?: unknown; data?: { reason?: unknown } } } | null | undefined)?.response
  return res?.status === 403 && res.data?.reason === 'password_mismatch'
}

/** How many tries this sign-in has left after a wrong current password, null when the server did not say. */
export function triesLeft(error: unknown): number | null {
  const left = (error as { response?: { data?: { attempts_left?: unknown } } } | null | undefined)?.response?.data?.attempts_left
  return wrongCurrentPassword(error) && typeof left === 'number' ? left : null
}

/** When the server closed checking the current password after too many wrong ones: when it opens again, and whether
 * signing in with the password opens it at once. Null for any other failure. */
export function confirmClosed(error: unknown): { retryAt: string; reopensBySignIn: boolean } | null {
  const res = (error as { response?: { status?: unknown; data?: { reason?: unknown; retry_at?: unknown; reopens_by_sign_in?: unknown } } } | null | undefined)?.response
  if (res?.status !== 403 || res.data?.reason !== 'password_confirm_closed') return null
  return { retryAt: String(res.data.retry_at ?? ''), reopensBySignIn: res.data.reopens_by_sign_in === true }
}

/** Whether nothing was saved because the account changed meanwhile (an administrator's reset, say). */
export function changedMeanwhile(error: unknown): boolean {
  const res = (error as { response?: { status?: unknown; data?: { reason?: unknown } } } | null | undefined)?.response
  return res?.status === 409 && res.data?.reason === 'changed_meanwhile'
}
