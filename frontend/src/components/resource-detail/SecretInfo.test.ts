import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import SecretInfo from './SecretInfo'

// Without resource.secret.reveal a describe answer names the keys and their sizes and has no values.

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useResourceDetailOverlay', () => ({ useResourceDetailOverlay: () => {} }))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => {} }))
vi.mock('./useDrawerFollowsObject', () => ({ useDrawerFollowsObject: () => {} }))
vi.mock('./useDrawerFollowsEvents', () => ({ useDrawerFollowsEvents: () => {} }))
vi.mock('./useNamespacePodTable', () => ({ useNamespacePodTable: () => ({ unread: false, total: 0, items: [], note: null, nav: null }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation',
    resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false },
  })
})

// the window's markup for a describe answer
const render = (answer: Record<string, unknown>) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  qc.setQueryData(['secret-describe', 'ns', 's'], answer)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(SecretInfo, { name: 's', namespace: 'ns' }))))
}
const textOf = (html: string) => html.replace(/<[^>]*>/g, '')

// the text of the TLS section, between its title and the openssl hint
const tlsRows = (answer: Record<string, unknown>) => {
  const text = textOf(render({ type: 'kubernetes.io/tls', ...answer }))
  const from = text.indexOf('TLS certificate info')
  const to = text.indexOf('openssl', from)
  expect(from).toBeGreaterThanOrEqual(0)
  expect(to).toBeGreaterThan(from)
  return text.slice(from, to)
}

describe('the TLS rows of a Secret', () => {
  const keys = { data_keys: ['tls.crt', 'tls.key'], data_sizes: { 'tls.crt': 1164, 'tls.key': 1704 } }

  it('show each key with its size to who cannot read the values', () => {
    const out = tlsRows({ ...keys, can_reveal: false })
    expect(out).toContain('tls.crt1164 bytes')
    expect(out).toContain('tls.key1704 bytes')
    expect(out).not.toContain('not present')
    expect(out).not.toContain('PEM')
  })

  it('show each key with its size to who can', () => {
    const out = tlsRows({ ...keys, can_reveal: true, data_values: { 'tls.crt': 'cert', 'tls.key': 'key' } })
    expect(out).toContain('tls.crt1164 bytes')
    expect(out).toContain('tls.key1704 bytes')
    expect(out).not.toContain('not present')
  })

  it('show a key with an empty value as there', () => {
    const out = tlsRows({ data_keys: ['tls.crt', 'tls.key'], data_sizes: { 'tls.crt': 0, 'tls.key': 0 }, can_reveal: true, data_values: { 'tls.crt': '', 'tls.key': '' } })
    expect(out).toContain('tls.crt0 bytes')
    expect(out).toContain('tls.key0 bytes')
    expect(out).not.toContain('not present')
  })

  it('say not present for a key the Secret does not have', () => {
    const out = tlsRows({ data_keys: ['tls.crt'], data_sizes: { 'tls.crt': 1164 }, can_reveal: false })
    expect(out).toContain('tls.crt1164 bytes')
    expect(out).toContain('tls.keynot present')
  })
})

// The server puts a value into data_values as the text it is, not as base64.
describe('the values of a describe answer', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n'

  it('marks a PEM certificate', () => {
    const out = tlsRows({ data_keys: ['tls.crt', 'tls.key'], data_sizes: { 'tls.crt': pem.length, 'tls.key': 3 }, can_reveal: true, data_values: { 'tls.crt': pem, 'tls.key': 'key' } })
    expect(out).toContain(`tls.crt${pem.length} bytes(PEM format)`)
  })

  const config = JSON.stringify({ auths: { 'registry.example.com': { username: 'robot', password: 'hunter2-password', auth: 'cm9ib3Q6aHVudGVyMi1wYXNzd29yZA==' } } })
  const docker = { type: 'kubernetes.io/dockerconfigjson', data_keys: ['.dockerconfigjson'], data_sizes: { '.dockerconfigjson': config.length } }

  it('lists the registries of a Docker config and no password', () => {
    const html = render({ ...docker, can_reveal: true, data_values: { '.dockerconfigjson': config } })
    const out = textOf(html)
    expect(out).toContain('Docker registry info')
    expect(out).toContain('registry.example.com(user: robot)')
    expect(html).not.toContain('hunter2-password')
    expect(html).not.toContain('cm9ib3Q6aHVudGVyMi1wYXNzd29yZA==')
  })

  it('has no registry section for who cannot read the values', () => {
    const out = textOf(render({ ...docker, can_reveal: false }))
    expect(out).toContain('.dockerconfigjson')
    expect(out).not.toContain('Docker registry info')
    expect(out).not.toContain('registry.example.com')
  })
})
