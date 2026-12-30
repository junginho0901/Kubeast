import { describe, expect, it } from 'vitest'
import { createInstance } from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { resetRefusal } from './lastAdmin'
import { adminsLeftNotice, MUST_CHANGE_BY_DEFAULT, resetResultNotice, tempPasswordBadge } from './tempPassword'

async function tFor(lng: 'en' | 'ko') {
  const instance = createInstance()
  await instance.init({ lng, resources: { en: { translation: en }, ko: { translation: ko } } })
  return (key: string, fallback: string, options?: Record<string, unknown>) => instance.t(key, { defaultValue: fallback, ...options }) as string
}

describe('a temporary password on the Users screen', () => {
  it('starts the creation forms with the change asked for', () => {
    expect(MUST_CHANGE_BY_DEFAULT).toBe(true)
  })

  it('marks the account, and says when it ran out', async () => {
    const tr = await tFor('en')
    expect(tempPasswordBadge(tr, { must_change_password: false })).toBeNull()
    expect(tempPasswordBadge(tr, { must_change_password: true })?.title).toBe(en.adminUsers.tempPassword.noLimit)
    const expired = tempPasswordBadge(tr, { must_change_password: true, temp_password_expires_at: '2026-01-01T00:00:00Z', temp_password_expired: true })
    expect(expired).toMatchObject({ text: en.adminUsers.tempPassword.expired, expired: true })
  })

  it('tells who reset it whether it has an end', async () => {
    const tr = await tFor('ko')
    expect(resetResultNotice(tr, undefined)).toBe(ko.adminUsers.resetResult.mustChangeNoLimit)
    expect(resetResultNotice(tr, '2026-12-31T00:00:00Z')).toContain('2026')
  })

  it('counts the admins left only when the server did', async () => {
    const tr = await tFor('en')
    expect(adminsLeftNotice(tr, undefined, undefined)).toBeNull()
    expect(adminsLeftNotice(tr, 1, undefined)).toBe(en.adminUsers.resetResult.adminsLeft.replace('{{n}}', '1'))
    expect(adminsLeftNotice(tr, 2, '2026-12-01T00:00:00Z')).toContain('single sign-on')
  })

  it('words a refused reset for one own account apart from another', async () => {
    const tr = await tFor('en')
    const refused = { response: { data: { code: 'last_admin' } } }
    expect(resetRefusal(refused, tr, true, 'x')).toBe(en.adminUsers.lastAdminOwnReset)
    expect(resetRefusal(refused, tr, false, 'x')).toBe(en.adminUsers.lastAdminReset)
    expect(resetRefusal({ response: { data: { detail: 'why' } } }, tr, false, 'x')).toBe('why')
  })
})
