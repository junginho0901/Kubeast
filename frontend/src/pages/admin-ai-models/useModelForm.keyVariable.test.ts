import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// "Custom / Other" offered OPENAI_API_KEY as its key variable, so a setting for another company's address that kept it
// sent that company OpenAI's key. It offers none now, and since ai-service gives a setting with no key variable no key
// (OPENAI_API_KEY for an openai one), Test and Save wait for a name for any provider that needs a key, in Add model and in setup.

const saved = vi.hoisted(() => ({ creates: [] as unknown[] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: undefined, isLoading: false, isFetching: false, error: null }),
  useMutation: () => ({ mutate: (payload: unknown) => saved.creates.push(payload), reset: () => {}, isPending: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: () => {} }),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key }) }))

import { getProvider, keyVariableMissing, keyVariablePlaceholder, keyVariableRefused, PROVIDER_CATALOG } from '@/constants/modelCatalog'
import { api } from '@/services/api'
import { useModelForm } from './useModelForm'
import formSource from './ModelConfigForm.tsx?raw'
import pageSource from '../AdminAIModels.tsx?raw'
import setupSource from '../setup/SetupAIModelPage.tsx?raw'

const render = () => fakeRender(useModelForm)
const FAKE_KEY = 'sk-fake-0000-not-a-key'

beforeEach(() => {
  vi.useFakeTimers()
  saved.creates.length = 0
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the key variable of a model setting', () => {
  it('is not offered for Custom / Other, whose placeholder names the form ai-service takes', () => {
    const custom = getProvider('custom')!
    expect(custom.defaultApiKeyEnv).toBe('')
    expect(keyVariablePlaceholder(custom)).toBe('KUBEAST_AI_KEY_<NAME>')
    expect(keyVariablePlaceholder(getProvider('openai')!)).toBe('OPENAI_API_KEY')
  })

  it('is missing only for a provider that needs a key and a field with no name', () => {
    for (const p of PROVIDER_CATALOG) {
      expect(keyVariableMissing(p, ''), p.id).toBe(p.needsApiKey)
      expect(keyVariableMissing(p, '   '), p.id).toBe(p.needsApiKey)
      expect(keyVariableMissing(p, 'KUBEAST_AI_KEY_X'), p.id).toBe(false)
    }
    expect(getProvider('ollama')!.needsApiKey).toBe(false)
  })

  it('keeps Add Model from saving or testing a Custom / Other setting until one is named', async () => {
    const test = vi.spyOn(api, 'testModelConnection').mockResolvedValue({ success: true, message: 'ok' })
    render().openCreateForm()
    render().setFormName('groq')
    render().handleProviderChange('custom')
    render().setFormModel('llama-4')
    render().setFormBaseUrl('https://api.groq.com/openai/v1')
    let form = render()
    expect(form.formApiKeyEnv).toBe('')
    expect(form.keyEnvMissing).toBe(true)

    form.handleSubmit()
    await form.handleTest()
    expect(saved.creates, 'nothing saved').toEqual([])
    expect(test, 'nothing tested').not.toHaveBeenCalled()
    expect(render().testResult?.success).toBe(false)

    render().setFormApiKeyEnv('KUBEAST_AI_KEY_GROQ')
    form = render()
    expect(form.keyEnvMissing).toBe(false)
    form.handleSubmit()
    expect(saved.creates).toHaveLength(1)
    expect(saved.creates[0]).toMatchObject({ provider: 'custom', api_key_env: 'KUBEAST_AI_KEY_GROQ' })
  })

  // the same names ai-service takes (tests/test_model_config_policy.py)
  it('is refused when it is no name ai-service takes, such as a key', () => {
    for (const name of ['', '  ', 'OPENAI_API_KEY', ' ANTHROPIC_API_KEY ', 'GEMINI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'KUBEAST_AI_KEY_GROQ', 'KUBEAST_AI_KEY_2']) {
      expect(keyVariableRefused(name), name).toBe(false)
    }
    for (const text of [FAKE_KEY, 'fake0key0with0no0prefix', 'DATABASE_URL', 'openai_api_key', 'KUBEAST_AI_KEY_', 'KUBEAST_AI_KEY_groq', `OPENAI_API_KEY=${FAKE_KEY}`]) {
      expect(keyVariableRefused(text), text).toBe(true)
    }
  })

  it('sends nothing with a key pasted in its place: no save, no test', async () => {
    const test = vi.spyOn(api, 'testModelConnection').mockResolvedValue({ success: true, message: 'ok' })
    render().openCreateForm()
    render().setFormName('mine')
    render().setFormModel('gpt-x')
    render().setFormApiKeyEnv(FAKE_KEY)
    const form = render()
    expect(form.keyEnvRefused).toBe(true)
    form.handleSubmit()
    await form.handleTest()
    expect(saved.creates, 'nothing saved').toEqual([])
    expect(test, 'nothing tested').not.toHaveBeenCalled()

    // a provider with no key field: its Test and Save go on, without the text
    render().handleProviderChange('ollama')
    render().setFormModel('llama')
    render().setFormApiKeyEnv(FAKE_KEY)
    const keyless = render()
    expect(keyless.keyEnvRefused).toBe(false)
    await keyless.handleTest()
    keyless.handleSubmit()
    expect(test).toHaveBeenCalledTimes(1)
    expect(saved.creates).toHaveLength(1)
    expect(JSON.stringify([test.mock.calls, saved.creates])).not.toContain(FAKE_KEY)
  })

  it('still offers each other provider its own variable', () => {
    render().openCreateForm()
    expect(render().formApiKeyEnv).toBe('OPENAI_API_KEY')
    for (const [id, variable] of [['anthropic', 'ANTHROPIC_API_KEY'], ['gemini', 'GEMINI_API_KEY'], ['azure', 'KUBEAST_AI_KEY_AZURE']]) {
      render().handleProviderChange(id)
      const form = render()
      expect(form.formApiKeyEnv, id).toBe(variable)
      expect(form.keyEnvMissing, id).toBe(false)
    }
  })

  it('makes Test and Save wait and says why under the field, in the form, the Add Model window and setup', () => {
    expect(formSource).toContain('disabled={testing || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}')
    expect(formSource).toContain('disabled={isSaving || !formName || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused || headersProblem}')
    expect(formSource).toContain('data-testid="model-key-env-missing"')
    expect(formSource).toContain('data-testid="model-key-env-refused"')
    expect(pageSource).toContain('!!form.baseUrlProblem || form.keyEnvMissing || form.keyEnvRefused || form.headersProblem}')
    expect(setupSource).toContain('disabled={aiTesting || !aiModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}')
    expect(setupSource).toContain('disabled={aiSaving || !aiModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}')
    expect(setupSource).toContain('data-testid="setup-key-env-missing"')
    expect(setupSource).toContain('data-testid="setup-key-env-refused"')
    for (const source of [formSource, setupSource]) {
      expect(source).toContain('placeholder={keyVariablePlaceholder(currentProviderDef)}')
      expect(source).not.toContain("|| 'OPENAI_API_KEY'")
    }
  })
})
