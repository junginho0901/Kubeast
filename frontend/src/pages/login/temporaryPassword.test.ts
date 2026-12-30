import { describe, expect, it } from 'vitest'
import { newPasswordErrorText, newPasswordProblem, signInBody, signInFailure } from './temporaryPassword'

const tr = (key: string) => key
const answer = (status: number, data: object) => ({ response: { status, data } })

describe('a sign-in with a temporary password', () => {
  it('opens the second step with the deadline and the minimum length the server answered', () => {
    const refused = answer(403, { code: 'password_change_required', expires_at: '2026-12-31T00:00:00Z', min_length: 15 })
    expect(signInFailure('first', refused)).toEqual({ kind: 'open_step', step: { expiresAt: '2026-12-31T00:00:00Z', minLength: 15 } })
    expect(newPasswordErrorText(tr, null, refused)).toBeNull()
  })

  it('counts an expired password as no failed try', () => {
    expect(signInFailure('first', answer(403, { code: 'temporary_password_expired' }))).toEqual({ kind: 'first_step', notice: 'expired', counts: false })
  })

  it('stays on the second step while the new password is refused', () => {
    for (const code of ['password_unchanged', 'password_too_short', 'password_not_stored']) {
      expect(signInFailure('new_password', answer(code === 'password_not_stored' ? 500 : 400, { code }))).toEqual({ kind: 'stay' })
    }
  })

  it('says to try the new password when it may have been stored', () => {
    for (const error of [answer(502, {}), new Error('no answer')]) {
      expect(signInFailure('new_password', error)).toEqual({ kind: 'first_step', notice: 'maybe_saved', counts: false })
    }
  })

  it('goes back when the temporary password signs in no more', () => {
    expect(signInFailure('new_password', answer(401, {}))).toEqual({ kind: 'first_step', notice: null, counts: true })
  })

  it('refuses two different fields and the temporary password itself before sending', () => {
    expect(newPasswordProblem('a', 'b', 't')).toBe('mismatch')
    expect(newPasswordProblem('t', 't', 't')).toBe('same')
    expect(newPasswordProblem('n', 'n', 't')).toBeNull()
  })

  it('sends new_password in the second step only', () => {
    expect(signInBody('a', 'b')).toEqual({ email: 'a', password: 'b' })
    expect(signInBody('a', 'b', 'c')).toEqual({ email: 'a', password: 'b', new_password: 'c' })
  })
})
