import { AxiosError } from 'axios'
import i18next from 'i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { client } from '@/services/api/client'
import { helmApi } from '@/services/api/helm'
import { helmWriteFailure } from './writeFailure'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const timedOut = new AxiosError('timeout of 55000ms exceeded', 'ECONNABORTED')

describe('a Helm write the screen stopped waiting for', () => {
  it('says it may still be running and where to look, per action, in both languages', () => {
    for (const [lng, words] of [['en', en], ['ko', ko]] as const) {
      const t = i18n.getFixedT(lng)
      const where = words.helmReleaseDetail.stillRunning
      expect(helmWriteFailure(timedOut, 'upgrade', t)).toEqual({ text: where.history, open: true })
      expect(helmWriteFailure(timedOut, 'rollback', t)).toEqual({ text: where.history, open: true })
      expect(helmWriteFailure(timedOut, 'uninstall', t)).toEqual({ text: where.list, open: true })
      expect(helmWriteFailure(timedOut, 'test', t)).toEqual({ text: where.pods, open: true })
    }
  })

  it('names the History tab as the screen does', () => {
    for (const words of [en, ko]) {
      const { stillRunning, rollback, upgrade, tabs } = words.helmReleaseDetail
      for (const text of [stillRunning.history, rollback.rollbackFailed, upgrade.upgradeFailed]) expect(text).toContain(tabs.history)
    }
  })

  it('waits 55 seconds for each of the four writes, under the 60 of the gateway', async () => {
    const seen: (number | undefined)[] = []
    const spies = (['put', 'post', 'delete'] as const).map((verb) =>
      vi.spyOn(client, verb).mockImplementation((...args: unknown[]) => {
        seen.push((args[verb === 'delete' ? 1 : 2] as { timeout?: number } | undefined)?.timeout)
        return Promise.resolve({ data: {} }) as never
      }))
    await helmApi.upgradeValues('a', 'b', { values: '', dryRun: false })
    await helmApi.rollback('a', 'b', { revision: 1, dryRun: false })
    await helmApi.test('a', 'b')
    await helmApi.uninstall('a', 'b', {})
    expect(seen).toEqual([55_000, 55_000, 55_000, 55_000])
    spies.forEach((s) => s.mockRestore())
  })

  it('keeps the server words for a hook past its limit and for a delete that ran', () => {
    const t = i18n.getFixedT('en')
    const answer = (code: string) => ({ response: { data: { code, detail: 'the hook migrate did not finish' } } })
    expect(helmWriteFailure(answer('hook_timeout'), 'upgrade', t)).toEqual({ text: `${en.helmReleaseDetail.hookTimeout} the hook migrate did not finish`, open: false })
    expect(helmWriteFailure(answer('deleted_with_errors'), 'uninstall', t)?.open).toBe(true)
    expect(helmWriteFailure({ response: { data: { detail: 'x' } } }, 'upgrade', t)).toBeUndefined()
  })
})
