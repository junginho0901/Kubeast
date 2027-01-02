import i18next from 'i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import ko from '../../i18n/locales/ko.json'
import { translateDetailLabel, translateDetailSection, type TranslateFn } from './detailLabel'

const catalog = (ko as { detail: Record<string, string> }).detail

// Kubernetes kinds and field names stay English: no Korean entry may exist for them.
const ENGLISH_ONLY = ['UID', 'Resource version', 'Generation', 'Finalizers', 'API version', 'Selector', 'Owner references', 'ConfigMap', 'QoS class', 'Taints', 'Tolerations', 'topologyKey:', 'Max skew', 'Access modes:']

const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort()

describe('detail label catalog', () => {
  it('has no Korean entry for Kubernetes kinds and field names, and no empty entries', () => {
    for (const label of ENGLISH_ONLY) expect(catalog).not.toHaveProperty(label)
    for (const v of Object.values(catalog)) expect(v.trim().length).toBeGreaterThan(0)
  })

  it('keeps every placeholder of a templated label in its Korean entry, and never uses a reserved option name', () => {
    for (const [k, v] of Object.entries(catalog)) {
      expect(placeholders(v), k).toEqual(placeholders(k))
      for (const reserved of ['count', 'context', 'ns', 'lng']) expect(placeholders(k), k).not.toContain(reserved)
    }
  })
})

describe('labels through i18next (the app registers the catalog as the detail namespace)', () => {
  const instance = i18next.createInstance()
  beforeAll(async () => {
    await instance.init({
      lng: 'ko',
      fallbackLng: 'en',
      ns: ['translation', 'detail'],
      defaultNS: 'translation',
      resources: { ko: { translation: ko, detail: catalog }, en: { translation: {}, detail: {} } },
      interpolation: { escapeValue: false },
    })
  })
  const t = (lng: string) => instance.getFixedT(lng) as unknown as TranslateFn

  it('returns the catalog entry when present and the English label otherwise', () => {
    expect(translateDetailLabel(t('ko'), 'Created')).toBe(catalog['Created'])
    expect(translateDetailLabel(t('ko'), 'UID')).toBe('UID')
    expect(translateDetailLabel(t('en'), 'Created')).toBe('Created')
    expect(translateDetailLabel(t('ko'), '')).toBe('')
  })

  it('fills placeholders in the Korean entry and in the English fallback', () => {
    expect(translateDetailLabel(t('ko'), 'Used by Pods ({{n}})', { n: 3 })).toBe(catalog['Used by Pods ({{n}})'].replace('{{n}}', '3'))
    expect(translateDetailLabel(t('en'), 'Used by Pods ({{n}})', { n: 3 })).toBe('Used by Pods (3)')
    expect(translateDetailLabel(t('ko'), 'Not In Catalog ({{n}}{{more}})', { n: 12, more: '+' })).toBe('Not In Catalog (12+)')
  })

  it('gives a section title its Korean term while a field label with the same word stays English', () => {
    expect(translateDetailSection(t('ko'), 'Finalizers')).toBe(catalog['section:Finalizers'])
    expect(translateDetailLabel(t('ko'), 'Finalizers')).toBe('Finalizers')
    expect(translateDetailSection(t('ko'), 'Subjects ({{n}})', { n: 2 })).toBe(catalog['section:Subjects ({{n}})'].replace('{{n}}', '2'))
    // no section entry: the plain entry, then the English title
    expect(translateDetailSection(t('ko'), 'Labels')).toBe(catalog['Labels'])
    expect(translateDetailSection(t('ko'), 'UID')).toBe('UID')
    expect(translateDetailSection(t('en'), 'Finalizers')).toBe('Finalizers')
  })

  it('looks up labels holding "." or ":" as whole keys', () => {
    expect(translateDetailLabel(t('ko'), 'No data')).toBe(catalog['No data'])
    expect(translateDetailLabel(t('ko'), 'No other instance of {{kind}} in the cluster.', { kind: 'Widget' })).toBe(catalog['No other instance of {{kind}} in the cluster.'].replace('{{kind}}', 'Widget'))
    expect(translateDetailLabel(t('ko'), 'Webhook: {{name}}', { name: 'w1' })).toBe(catalog['Webhook: {{name}}'].replace('{{name}}', 'w1'))
    expect(translateDetailLabel(t('ko'), 'tls.crt')).toBe('tls.crt')
  })
})

describe('the empty lines a namespace-limited person reads, in Korean', () => {
  it.each([
    'No pod in the namespaces you see uses this PriorityClass.',
    'No pod in the namespaces you see uses this RuntimeClass.',
    'No pod in the namespaces you see uses any of the bound ServiceAccounts.',
    'No ResourceClaim in the namespaces you see references this DeviceClass.',
    'No ResourceClaim in the namespaces you see currently allocates a device from this slice.',
    'No Ingress in the namespaces you see uses this IngressClass.',
    'No other instance of {{kind}} in the namespaces you see.',
  ])('%s', (label) => {
    expect(catalog[label]).toContain('보이는 Namespace에는')
  })
})
