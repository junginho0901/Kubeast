import { describe, expect, it } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { bulkCreateFailureRows, createRefusalText } from '@/pages/admin-users/bulkCreate'
import { passwordFailureText, passwordRuleText, signUpRefusalText } from './passwordRule'

async function instFor(lng: 'en' | 'ko') {
  const inst = i18next.createInstance()
  await inst.init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  return inst
}

async function trFor(lng: 'en' | 'ko') {
  const inst = await instFor(lng)
  return (key: string, fallback: string, opts?: Record<string, unknown>) => inst.t(key, { defaultValue: fallback, ...opts })
}

const refusal = (detail: string, rule: Record<string, unknown> = {}) =>
  Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { detail, ...rule } } })

// What auth-service answers for each rule (security.ValidatePassword), with a minimum of 12.
const RULES: Array<{ detail: string; code: string; values?: Record<string, string | number>; ko: string }> = [
  { detail: 'password must be at least 12 characters', code: 'password_too_short', values: { min_length: 12 }, ko: '비밀번호는 12자 이상이어야 합니다' },
  { detail: 'password must be at most 128 characters', code: 'password_too_long', values: { max_length: 128 }, ko: '비밀번호는 128자 이하여야 합니다' },
  { detail: 'password is too common', code: 'password_too_common', ko: '너무 흔한 비밀번호입니다' },
  { detail: 'password must not contain "qwerty"', code: 'password_common_word', values: { word: 'qwerty' }, ko: '비밀번호에 쓸 수 없는 단어가 들어 있습니다: qwerty' },
  { detail: 'password must not be the account name', code: 'password_is_account_name', ko: '계정 이름과 같은 비밀번호는 쓸 수 없습니다' },
]

describe('a password the rules refused', () => {
  it("is worded in Korean from the rule's code and values, and in English as the server wrote it", async () => {
    const [koTr, enTr] = [await trFor('ko'), await trFor('en')]
    for (const r of RULES) {
      expect(passwordRuleText(r, r.detail, koTr)).toBe(r.ko)
      expect(passwordRuleText(r, r.detail, enTr)).toBe(r.detail)
    }
  })

  it('has an English and a Korean entry for every rule and no other', () => {
    const block = (cat: unknown) => (cat as { account: { passwordRule: Record<string, string> } }).account.passwordRule
    const codes = RULES.map((r) => r.code).sort()
    expect(Object.keys(block(en)).sort()).toEqual(codes)
    expect(Object.keys(block(ko)).sort()).toEqual(codes)
  })

  it("keeps the server's English for another refusal and for a rule this screen does not know", async () => {
    const tr = await trFor('ko')
    expect(passwordRuleText({}, 'Invalid email', tr)).toBe('Invalid email')
    expect(passwordRuleText({ code: 'role_name_taken' }, 'name taken', tr)).toBe('name taken')
    expect(passwordRuleText({ code: 'password_newer_rule', values: { n: 3 } }, 'password breaks a newer rule', tr)).toBe('password breaks a newer rule')
    expect(passwordRuleText(null, 'x', tr)).toBe('x')
  })

  it("says one's own change and a sign-up in the reader's language", async () => {
    const tr = await trFor('ko')
    const short = refusal(RULES[0].detail, { code: RULES[0].code, values: RULES[0].values })
    expect(passwordFailureText(short, tr)).toBe(RULES[0].ko)
    expect(passwordFailureText(refusal('Invalid current password'), tr)).toBe('Invalid current password')
    expect(passwordFailureText(new Error('Network Error'), tr)).toBe('Network Error')
    expect(signUpRefusalText(short, tr)).toBe(RULES[0].ko)
    expect(signUpRefusalText(refusal('Invalid email'), tr)).toBe('Invalid email')
    expect(signUpRefusalText(new Error('Network Error'), tr)).toBe('')
  })

  it("adds the rule to an admin's form and file in the reader's language", async () => {
    const word = RULES[3]
    expect(createRefusalText(await trFor('ko'), 'password', word.detail, word)).toBe(`${ko.adminUsers.bulkFailure.password}: ${word.ko}`)
    expect(createRefusalText(await trFor('en'), 'password', word.detail, word)).toBe(`the password does not meet the policy: ${word.detail}`)
    expect(createRefusalText(await trFor('ko'), 'password', word.detail)).toBe(`${ko.adminUsers.bulkFailure.password}: ${word.detail}`)
    expect(createRefusalText(await trFor('ko'), 'team', 'ghost', { code: 'password_too_short' })).toBe(`${ko.adminUsers.bulkFailure.team}: ghost`)
    const koInst = await instFor('ko')
    expect(bulkCreateFailureRows(koInst.t.bind(koInst), [{ email: 'a@example.com', reason: 'password', detail: word.detail, code: word.code, values: word.values }]))
      .toEqual([`a@example.com: ${ko.adminUsers.bulkFailure.password}: ${word.ko}`])
  })
})
