import i18next from 'i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import ko from '../i18n/locales/ko.json'
import cases from './clusterRefused.cases.json'
import { CLUSTER_CREDENTIALS_REFUSED, refusalInTheirLanguage, refusedInTheirLanguage } from './clusterRefused'

beforeAll(async () => {
  await i18next.init({ lng: 'ko', resources: { ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

describe('a refusal of the credentials told in words only', () => {
  // the server's sentences, which k8s-service's test holds to the same file
  it.each([[cases.credentialsDetail, 'c1'], [cases.classifyCommandError, 'here']])('is said in the chosen language (%s)', (words, cluster) => {
    expect(refusalInTheirLanguage(words, 'here')).toBe(i18next.t('common.clusterCredentialsRefused', { cluster }))
  })

  it('is told by its code where a refusal carries one', () => {
    const r = { reason: 'any words', code: CLUSTER_CREDENTIALS_REFUSED, cluster: 'c2' }
    expect(refusedInTheirLanguage(r, 'here')).toBe(i18next.t('common.clusterCredentialsRefused', { cluster: 'c2' }))
    expect(refusedInTheirLanguage({ reason: 'pods "web" is forbidden' }, 'here')).toBe('pods "web" is forbidden')
  })

  it('leaves other words as they are', () => {
    expect(refusalInTheirLanguage('pods "web" is forbidden', 'here')).toBe('pods "web" is forbidden')
  })
})
