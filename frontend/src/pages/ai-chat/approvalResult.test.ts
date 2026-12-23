import { describe, expect, it } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { approvalResult } from './approvalResult'

const INTERRUPTED =
  "interrupted: ai-service stopped before this run's outcome was written, so whether it changed the cluster is not known; check the cluster before asking again"

async function trFor(lng: 'en' | 'ko') {
  const inst = i18next.createInstance()
  await inst.init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  return (key: string, fallback: string) => inst.t(key, { defaultValue: fallback })
}

describe("an approval card's result", () => {
  it("words the sentences ai-service wrote from their key in the reader's language", async () => {
    const ko = await trFor('ko')
    expect(approvalResult({ result: INTERRUPTED, result_key: 'interrupted' }, ko)).toEqual({
      text: '중단됨: 이 실행의 결과를 적기 전에 ai-service가 멈춰 클러스터가 바뀌었는지 알 수 없습니다. 다시 요청하기 전에 클러스터를 확인하세요.',
      sentence: true,
    })
    expect(approvalResult({ result: 'audit unavailable', result_key: 'audit_unavailable' }, ko)?.text)
      .toBe('실행하지 않았습니다. 이 승인을 감사 로그에 기록할 수 없어 실행하지 않고 닫았습니다.')
    expect(approvalResult({ result: 'audit unavailable', result_key: 'audit_unavailable' }, await trFor('en'))?.text)
      .toBe('Not run: the audit log could not take the record of this approval, so the call was closed without running.')
  })

  it("words a late run's sentence from its key and keeps the tool's output under it as it came", async () => {
    const output = 'deployment.apps/web patched\n\nwarning: two paragraphs'
    const late = (status: string) => `${status} after this approval was ended as interrupted: the run took longer than 10 minutes.`
    expect(approvalResult({ result: `${late('executed')}\n\n${output}`, result_key: 'late_executed' }, await trFor('ko'))).toEqual({
      text: '이 승인이 중단으로 끝난 뒤에 실행되었습니다. 실행이 10분을 넘겼습니다.',
      sentence: true,
      output,
    })
    expect(approvalResult({ result: `${late('failed')}\n\nerror: the server rejected the patch`, result_key: 'late_failed' }, await trFor('en'))).toEqual({
      text: 'Failed after this approval was ended as interrupted: the run took longer than 10 minutes.',
      sentence: true,
      output: 'error: the server rejected the patch',
    })
    expect(approvalResult({ result: `${late('failed')}\n\n`, result_key: 'late_failed' }, await trFor('ko'))).toEqual({
      text: '이 승인이 중단으로 끝난 뒤에 실패했습니다. 실행이 10분을 넘겼습니다.',
      sentence: true,
    })
  })

  it("shows a tool's output as it came, in every language", async () => {
    const output = 'deployment.apps/web scaled'
    for (const lng of ['en', 'ko'] as const) {
      const tr = await trFor(lng)
      expect(approvalResult({ result: output, result_key: '' }, tr)).toEqual({ text: output, sentence: false })
      expect(approvalResult({ result: output }, tr)).toEqual({ text: output, sentence: false })
    }
  })

  it("keeps the server's English for a key this screen does not know, and shows nothing without a result", async () => {
    const tr = await trFor('ko')
    expect(approvalResult({ result: 'closed: a newer reason', result_key: 'newer_reason' }, tr)).toEqual({ text: 'closed: a newer reason', sentence: true })
    expect(approvalResult({ result: 'closed: a newer reason\n\nkubectl output', result_key: 'newer_reason' }, tr))
      .toEqual({ text: 'closed: a newer reason', sentence: true, output: 'kubectl output' })
    expect(approvalResult({ result: null, result_key: '' }, tr)).toBeNull()
    expect(approvalResult(null, tr)).toBeNull()
  })

  it('has an English and a Korean sentence for every key ai-service writes', () => {
    const block = (cat: unknown) => (cat as { aiChat: { approval: { result: Record<string, string> } } }).aiChat.approval.result
    expect(Object.keys(block(en)).sort()).toEqual(['audit_unavailable', 'interrupted', 'late_executed', 'late_failed', 'superseded'])
    expect(Object.keys(block(ko)).sort()).toEqual(Object.keys(block(en)).sort())
  })
})
