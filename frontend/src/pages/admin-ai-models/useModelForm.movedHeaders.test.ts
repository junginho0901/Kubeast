import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const saved = vi.hoisted(() => ({ sent: [] as any[] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: undefined, isLoading: false, isFetching: false, error: null }),
  useMutation: () => ({ mutate: (payload: unknown) => saved.sent.push(payload), reset: () => {}, isPending: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: () => {} }),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key }) }))

import type { ModelConfigResponse } from '@/services/api'
import { useModelForm } from './useModelForm'

const CONFIG = {
  id: 3, name: 'own', provider: 'custom', model: 'm', base_url: 'https://llm.example.com/v1', api_key_env: 'KUBEAST_AI_KEY_X',
  api_key_secret_name: null, api_key_secret_key: null, extra_headers: { 'X-Tenant': '***' }, tls_verify: true, ca_cert: null,
  options: null, context_tokens: null, enabled: true, is_default: false, tier: 'default',
} as unknown as ModelConfigResponse

const render = () => fakeRender(useModelForm)
const open = (config: ModelConfigResponse = CONFIG) => render().openEditForm(config)
const sent = () => {
  render().handleSubmit()
  return saved.sent.at(-1)?.data
}

beforeEach(() => {
  vi.useFakeTimers()
  saved.sent.length = 0
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
})

describe('stored extra headers and a new address', () => {
  it('are left alone while the address and provider stay', () => {
    open()
    render().setFormBaseUrl('https://LLM.example.com/other')
    expect(render().headersMoved).toBe(false)
    expect(sent()).not.toHaveProperty('extra_headers')
  })

  it('keep Save waiting until they are entered again or removed', () => {
    open()
    render().setFormBaseUrl('https://other.example.com/v1')
    expect(render().headersMoved).toBe(true)
    for (const text of ['', 'not json', '[]', '{"X-Tenant":"***"}', '{"X-Tenant":1}']) {
      render().setFormHeaders(text)
      expect(render().headersProblem, text).toBe(true)
      render().handleSubmit()
    }
    expect(saved.sent).toEqual([])
    render().setFormHeaders('{}')
    expect(sent()).toMatchObject({ extra_headers: {} })
    render().setFormHeaders('{"X-Tenant":"new"}')
    expect(sent()).toMatchObject({ extra_headers: { 'X-Tenant': 'new' } })
  })

  it('count a provider change and an emptied address as moves', () => {
    open()
    render().setFormBaseUrl('')
    expect(render().headersMoved).toBe(true)
    open()
    render().handleProviderChange('openai')
    expect(render().headersMoved).toBe(true)
  })
})

describe('an emptied Base URL', () => {
  it('is sent as null on an edit', () => {
    open({ ...CONFIG, extra_headers: {} })
    render().setFormBaseUrl('')
    expect(sent().base_url).toBeNull()
  })

  it('is left out of a new config', () => {
    render().openCreateForm()
    render().setFormName('n')
    render().setFormModel('m')
    render().setFormApiKeyEnv('KUBEAST_AI_KEY_X')
    render().handleSubmit()
    expect(saved.sent[0].base_url).toBeUndefined()
  })
})
