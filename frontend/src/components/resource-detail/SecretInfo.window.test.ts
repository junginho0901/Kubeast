import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import SecretInfo from './SecretInfo'

// What a Secret's window draws before and after Show, and what it gives the floating chat.

const seen = vi.hoisted(() => ({ chat: [] as unknown[], copied: [] as string[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useResourceDetailOverlay', () => ({ useResourceDetailOverlay: (layer: unknown) => { seen.chat.push(layer) } }))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => {} }))
vi.mock('@/services/api', () => ({ api: { getServiceAccounts: async () => [] } }))
vi.mock('@/utils/clipboard', () => ({ copyText: async (text: string) => { seen.copied.push(text); return true } }))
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

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null; seen.chat = []; seen.copied = [] })

const open = async (answer: Record<string, unknown>) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['secret-describe', 'ns', 's'], answer)
  mounted = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(SecretInfo, { name: 's', namespace: 'ns' }))))
  await mounted.settle()
  return mounted
}
const buttons = (m: Mounted, label: string) => m.findAll((n: FakeNode) => m.props(n)['aria-label'] === label)
// every text and attribute on the page
const drawn = (m: Mounted) => m.text() + m.findAll(() => true).map((n) => JSON.stringify(n.attributes ?? {})).join('')

const base64 = (text: string) => btoa(text)
const PASSWORD = 'fake-password-1'
const TOKEN = 'fake-identity-token'
const REGISTRY_TOKEN = 'fake-registry-token'
const docker = (auths: unknown) => {
  const config = JSON.stringify({ auths })
  return { type: 'kubernetes.io/dockerconfigjson', data_keys: ['.dockerconfigjson'], data_sizes: { '.dockerconfigjson': new TextEncoder().encode(config).length }, can_reveal: true, data_values: { '.dockerconfigjson': config } }
}

describe('the Docker registry section', () => {
  it.each([
    ['an array', [{ username: 'u' }]],
    ['a text', 'abcdef'],
    ['a number', 5],
    ['nothing', null],
  ])('is not drawn where auths is %s', async (_name, auths) => {
    const m = await open(docker(auths))
    expect(m.text()).toContain('.dockerconfigjson')
    expect(m.text()).not.toContain('Docker registry info')
  })

  it.each([
    ['an object', { a: 1 }],
    ['an array', [{ a: 1 }]],
    ['a number', 7777],
  ])('keeps the window and names no user where username is %s', async (_name, username) => {
    const m = await open(docker({ 'registry.example.com': { username }, 'other.example.com': null, 'third.example.com': 'text' }))
    expect(m.text()).toContain('registry.example.com')
    expect(m.text()).toContain('other.example.com')
    expect(m.text()).toContain('third.example.com')
    expect(m.text()).not.toContain('(user:')
  })

  it.each([
    ['the password', { username: PASSWORD, password: PASSWORD }],
    ['the password in auth', { username: PASSWORD, auth: base64(`robot:${PASSWORD}`) }],
    ['the whole auth', { username: base64(`robot:${PASSWORD}`), auth: base64(`robot:${PASSWORD}`) }],
    ['the identity token', { username: TOKEN, identitytoken: TOKEN }],
    ['the registry token', { username: REGISTRY_TOKEN, registrytoken: REGISTRY_TOKEN }],
  ])('hides a user name that is %s, and gives no secret to the page or the chat', async (_name, entry) => {
    const m = await open(docker({ 'registry.example.com': entry }))
    expect(m.text()).toContain('registry.example.com(user: ••••••••)')
    for (const secret of [entry.username, PASSWORD]) {
      expect(drawn(m)).not.toContain(secret)
      expect(JSON.stringify(seen.chat)).not.toContain(secret)
    }
  })

  it.each([
    ['the password but for a newline on the name', { username: `${PASSWORD}\n`, password: PASSWORD }],
    ['the password but for spaces on the password', { username: PASSWORD, password: `  ${PASSWORD} ` }],
    ['the password in auth but for a NUL at its end', { username: PASSWORD, auth: base64(`robot:${PASSWORD}\0`) }],
    ['a token beside an empty password', { username: TOKEN, password: '' }],
    ['a token beside an empty password in auth', { username: TOKEN, auth: base64(`${TOKEN}:`) }],
    ['a token beside x-oauth-basic', { username: TOKEN, password: 'x-oauth-basic' }],
    ['a token beside x-oauth-basic in auth', { username: TOKEN, auth: base64(`${TOKEN}:x-oauth-basic\n`) }],
  ])('hides a user name that is %s', async (_name, entry) => {
    const m = await open(docker({ 'registry.example.com': entry }))
    expect(m.text()).toContain('registry.example.com(user: ••••••••)')
    for (const secret of [PASSWORD, TOKEN]) expect(drawn(m)).not.toContain(secret)
  })

  it.each([
    ['nothing but the name', { username: TOKEN }],
    ['empty secrets only', { username: TOKEN, password: '', auth: '', identitytoken: ' ' }],
    ['x-oauth-basic beside an identity token', { username: TOKEN, password: 'x-oauth-basic', identitytoken: 'fake-other' }],
  ])('hides a user name where the entry has %s', async (_name, entry) => {
    const m = await open(docker({ 'registry.example.com': entry }))
    expect(m.text()).toContain('registry.example.com(user: ••••••••)')
    expect(drawn(m)).not.toContain(TOKEN)
  })

  it.each([
    ['a password and an empty auth', { username: 'robot', password: PASSWORD, auth: '' }],
    ['an empty password and the password in auth', { username: 'robot', password: '', auth: base64(`robot:${PASSWORD}`) }],
    ['an empty password and an identity token', { username: 'robot', password: '', identitytoken: TOKEN }],
    ['a registry token alone', { username: 'robot', registrytoken: REGISTRY_TOKEN }],
  ])('shows a plain user name beside %s', async (_name, entry) => {
    const m = await open(docker({ 'registry.example.com': entry }))
    expect(m.text()).toContain('registry.example.com(user: robot)')
  })

  it('draws an entry with long runs of spaces without delay', async () => {
    const spaced = `x${' '.repeat(80_000)}x`
    const started = performance.now()
    const m = await open(docker({ 'registry.example.com': { username: spaced, password: spaced, auth: base64(spaced), identitytoken: spaced, registrytoken: spaced } }))
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(m.text()).toContain('registry.example.com(user: ••••••••)')
  }, 120_000)

  it('compares a password of letters beyond ASCII as the text it is', async () => {
    const secret = '비밀-암호'
    const auth = btoa(String.fromCharCode(...new TextEncoder().encode(`robot:${secret}`)))
    const m = await open(docker({ 'registry.example.com': { username: secret, auth } }))
    expect(drawn(m)).not.toContain(secret)
  })

  it.each([
    [`https://robot:${PASSWORD}@registry.example.com/v2/`, 'https://registry.example.com/v2/'],
    [`robot:${PASSWORD}@registry.example.com`, 'registry.example.com'],
    [`//robot:${PASSWORD}@registry.example.com`, '//registry.example.com'],
    [`robot:pa//${PASSWORD}@x@registry.example.com`, 'registry.example.com'],
  ])('takes the user part out of the address %s', async (address, shown) => {
    const m = await open(docker({ [address]: { username: 'robot', password: 'other' } }))
    // from the label on: nothing of the user part may stand before the address
    expect(m.text()).toContain(`Registries${shown}(user: robot)`)
    expect(drawn(m)).not.toContain(PASSWORD)
    expect(JSON.stringify(seen.chat)).not.toContain(PASSWORD)
  })
})

describe('a value that is not UTF-8 text', () => {
  const answer = (value: string, size: number) => ({ type: 'Opaque', data_keys: ['k'], data_sizes: { k: size }, can_reveal: true, data_values: { k: value } })
  const NOTE = 'This value is not UTF-8 text'

  it('says so under Show in place of damaged letters, and offers no copy', async () => {
    // the bytes a FF 00 FE b as the server's JSON gives them
    const m = await open(answer('a\uFFFD\u0000\uFFFDb', 5))
    expect(buttons(m, 'Copy value')).toHaveLength(0)
    await m.click(buttons(m, 'Show')[0])
    expect(m.text()).toContain(NOTE)
    expect(m.text()).toContain('YAML tab')
    expect(m.text()).not.toContain('\uFFFD')
  })

  it.each([
    ['Korean', '한글 값'],
    ['emoji', 'ok 🚀'],
    ['a newline at the end', 'line\n'],
    ['a U+FFFD of its own', 'a\uFFFDb'],
  ])('is not what %s is', async (_name, value) => {
    const m = await open(answer(value, new TextEncoder().encode(value).length))
    await m.click(buttons(m, 'Show')[0])
    expect(m.text()).toContain(value)
    expect(m.text()).not.toContain(NOTE)
    await m.click(buttons(m, 'Copy value')[0])
    expect(seen.copied).toEqual([value])
  })

  it('is not what an empty value is', async () => {
    const m = await open(answer('', 0))
    await m.click(buttons(m, 'Show')[0])
    expect(m.text()).toContain('(empty)')
    expect(m.text()).not.toContain(NOTE)
  })
})
