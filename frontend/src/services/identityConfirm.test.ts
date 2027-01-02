import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SSO_ERROR_KEYS } from '@/utils/ssoErrors'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { afterRefusal, confirmFailure, confirmFailureText, keepForReauth, keepReauthReturn, reauthReturn, sitePath, ssoNext, takeKept } from './identityConfirm'
import { forgetPerson, holdPerson } from './personStorage'

// Asking again who a person is (403 recent_sign_in_required): what the screens keep, send again and say.

function storage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (k: string) => values.get(k) ?? null,
    key: (i: number) => [...values.keys()][i] ?? null,
    removeItem: (k: string) => void values.delete(k),
    setItem: (k: string, v: string) => void values.set(k, v),
  }
}

const refused = (data: unknown, status = 403) => ({ response: { status, data } })
const recent = refused({ reason: 'recent_sign_in_required', ways: ['password', 'oidc'], needs_new_sign_in: false })
const ok = () => new Response('{}', { status: 200 })

// a fetch whose answers are given by hand, in the order the calls left
let calls: string[] = []
let answers: ((r: Response) => void)[] = []

beforeEach(() => {
  vi.resetModules()
  calls = []
  answers = []
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    calls.push(String(url))
    return new Promise<Response>((resolve) => answers.push(resolve))
  }))
  vi.stubGlobal('window', { localStorage: storage(), sessionStorage: storage(), location: { pathname: '/account', search: '', assign: () => undefined } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('one confirmation at a time, apart from the refresh', () => {
  it('asked twice at once sends one request', async () => {
    const { confirmIdentity } = await import('./auth')
    const first = confirmIdentity('a')
    const second = confirmIdentity('a')
    expect(second).toBe(first)
    expect(calls).toEqual(['/api/v1/auth/confirm'])
    answers[0](ok())
    await first
  })

  it('waits for a refresh under way', async () => {
    const { confirmIdentity, refreshSession } = await import('./auth')
    const refresh = refreshSession()
    const confirm = confirmIdentity('a')
    await settle()
    expect(calls).toEqual(['/api/v1/auth/refresh'])
    answers[0](ok())
    await refresh
    await settle()
    expect(calls).toEqual(['/api/v1/auth/refresh', '/api/v1/auth/confirm'])
    answers[1](ok())
    expect((await confirm).ok).toBe(true)
  })

  it('a refresh asked while confirming sends nothing', async () => {
    const { confirmIdentity, refreshSession } = await import('./auth')
    const confirm = confirmIdentity('a')
    const refresh = refreshSession()
    answers[0](ok())
    expect([(await confirm).ok, await refresh]).toEqual([true, true])
    expect(calls).toEqual(['/api/v1/auth/confirm'])
  })
})

describe('the refused request', () => {
  it('asks once: refused again after the confirmation, it shows the failure', () => {
    expect(afterRefusal(recent, false)).toEqual({ ways: ['password', 'oidc'], needsNewSignIn: false })
    expect(afterRefusal(recent, true)).toBeNull()
  })

  it('is no other failure', () => {
    for (const other of [refused({ reason: 'password_mismatch' }), refused({ reason: 'recent_sign_in_required' }, 401), new Error('x'), null]) {
      expect(afterRefusal(other, false), JSON.stringify(other)).toBeNull()
    }
  })
})

describe('what is kept while at the provider', () => {
  it('comes back once, to the same person only', () => {
    keepForReauth('u1', 'apiKey', { name: 'ci' })
    expect(takeKept('u1', 'consent:c')).toBeNull()
    expect(takeKept('u1', 'apiKey')).toEqual({ name: 'ci' })
    expect(takeKept('u1', 'apiKey')).toBeNull()
    keepForReauth('u1', 'apiKey', { name: 'ci' })
    expect(takeKept('u2', 'apiKey')).toBeNull()
    expect(takeKept('u1', 'apiKey')).toBeNull()
  })

  it('is dropped at a sign-out the person asks for, not at a session that ended, and when another person is read', () => {
    const kept = () => window.sessionStorage.getItem('kubeast:reauth-kept')
    holdPerson('u1')
    keepForReauth('u1', 'adminCreateUser', { name: 'Kim', email: 'kim@example.com' })
    holdPerson('u1')
    forgetPerson()
    expect(kept(), 'the session ended').toContain('kim@example.com')
    forgetPerson(true)
    expect(kept(), 'signed out').toBeNull()

    holdPerson('u1')
    keepForReauth('u1', 'adminCreateUser', { name: 'Kim', email: 'kim@example.com' })
    holdPerson('u2')
    expect(kept(), 'another person').toBeNull()
  })

  it('goes on to a path of this site only', () => {
    for (const away of ['//evil.example', '/\\evil.example', 'https://evil.example/x', '', 'account', '/reauth', null]) {
      expect(sitePath(away), String(away)).toBe('/')
    }
    expect(sitePath('/oauth/consent?client_id=a&state=b')).toBe('/oauth/consent?client_id=a&state=b')
    keepReauthReturn('//evil.example')
    expect(reauthReturn()).toBe('/')
  })

  it('keeps a long sign-in address in the tab', () => {
    expect(ssoNext('/account')).toBe('/account')
    const long = `/oauth/consent?state=${'a'.repeat(2000)}`
    expect(ssoNext(long)).toBe('/reauth')
    expect(reauthReturn()).toBe(long)
  })
})

describe('every reason has its words', () => {
  it('of a confirmation', async () => {
    const tr = (_key: string, fallback: string, values?: Record<string, unknown>) =>
      fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name]))
    const said = (status: number, body: Record<string, unknown>) => confirmFailureText(confirmFailure(status, body), tr)
    expect(said(404, {})).toContain('being upgraded')
    expect(said(403, { reason: 'password_mismatch', attempts_left: 3 })).toContain('Tries left')
    expect(said(429, { reason: 'password_confirm_closed', retry_at: '2026-12-29T00:00:00Z' })).toContain('Too many wrong passwords')
    expect(said(429, { reason: 'password_confirm_closed', retry_at: '2026-12-29T00:00:00Z', reopens_by_sign_in: true })).toContain('log out')
    expect(said(403, { reason: 'password_confirm_unavailable' })).toContain('cannot confirm with a password')
    expect(confirmFailure(403, { reason: 'sign_in_ended' })).toEqual({ kind: 'ended' })
    expect(said(500, { detail: 'the server said no' })).toContain('the server said no')
    // a dropped connection: status 0 and no body
    expect(said(0, {})).toBe('Not confirmed. Try again in a moment.')
    for (const words of [en, ko]) expect(words.identityConfirm.noAnswer).toBeTruthy()
  })

  it('of the way back from the provider, in both languages', () => {
    for (const code of ['reauth_other_account', 'reauth_not_recent', 'reauth_not_stored']) {
      const key = SSO_ERROR_KEYS[code]?.[0] ?? ''
      const at = (words: unknown) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], words)
      expect([typeof at(en), typeof at(ko)], code).toEqual(['string', 'string'])
    }
  })
})
