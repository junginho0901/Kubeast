import { describe, expect, it } from 'vitest'
import { createInstance } from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { userActionRefusal } from './lastAdmin'

async function tFor(lng: 'en' | 'ko'): Promise<(key: string, fallback: string) => string> {
  const instance = createInstance()
  await instance.init({ lng, resources: { en: { translation: en }, ko: { translation: ko } } })
  return (key, fallback) => instance.t(key, fallback)
}

describe('a refused account change', () => {
  const refused = { response: { data: { code: 'last_admin', detail: 'server words' } } }

  it('says the last admin refusal in the screen language', async () => {
    expect(userActionRefusal(refused, await tFor('en'), 'x')).toBe(en.adminUsers.lastAdmin)
    expect(userActionRefusal(refused, await tFor('ko'), 'x')).toBe(ko.adminUsers.lastAdmin)
  })

  it('keeps the server words for another refusal, and the fallback without any', async () => {
    const t = await tFor('ko')
    expect(userActionRefusal({ response: { data: { detail: 'permission ceiling' } } }, t, 'x')).toBe('permission ceiling')
    expect(userActionRefusal({}, t, 'x')).toBe('x')
  })
})
