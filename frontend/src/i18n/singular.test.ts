import { createInstance } from 'i18next'
import { expect, it } from 'vitest'
import en from './locales/en.json'

it('writes the singular for one', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  const args = { count: 1, n: 1, done: 0, total: 1, hidden: 1, pods: 1, expected: 1, healthy: 1, days: 1, kinds: 'K', date: 'D', suffix: '' }
  for (const [key, words] of [
    ['netflows.lost', '1 lost event:'],
    ['dashboard.prometheusMore', '1 more series is'],
    ['nodes.drain.status.pods', '1 pod evicted'],
    ['logs.noMatch', '1 line is hidden'],
    ['clusterHygiene.message.networkPolicy', '(1 pod)'],
    ['clusterHygiene.message.networkPolicyCRDsUnread', '(1 pod)'],
    ['clusterHygiene.message.networkPolicyOther', '(1 pod)'],
    ['clusterHygiene.message.pdbBlocksDrain', '(1 pod,'],
    ['clusterHygiene.message.tlsExpires', '(1 day)'],
  ]) expect(i18n.t(key, args), key).toContain(words)
})
