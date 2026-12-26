import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { ModelConfigResponse } from '@/services/api'
import { CONTEXT_TOKENS_MAX, contextTokensValue } from './helpers'
import { MAX_FALLBACKS, candidates, listsShown, moved, without } from './fallbacks'
import ModelFallbacks from './ModelFallbacks'

vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))

const cfg = (id: number, fields: Partial<ModelConfigResponse> = {}) =>
  ({ id, name: `m${id}`, provider: 'openai', model: 'x', enabled: true, is_default: false, tier: 'default', ...fields }) as ModelConfigResponse

describe('the lists of next models', () => {
  it('are drawn only with two enabled models', () => {
    expect(listsShown([cfg(1)])).toBe(false)
    expect(listsShown([cfg(1), cfg(2, { enabled: false })])).toBe(false)
    expect(listsShown([cfg(1), cfg(2)])).toBe(true)
  })

  it('offer the enabled models that are not the model itself nor already in its list', () => {
    const all = [cfg(1, { fallbacks: [2] }), cfg(2), cfg(3), cfg(4, { enabled: false })]
    expect(candidates(all, all[0]).map((c) => c.id)).toEqual([3])
    expect(candidates(all, all[1]).map((c) => c.id)).toEqual([1, 3])
  })

  it('offer nothing once the list is full', () => {
    const ids = Array.from({ length: MAX_FALLBACKS + 1 }, (_, i) => i + 2)
    const all = [cfg(1, { fallbacks: ids.slice(0, MAX_FALLBACKS) }), ...ids.map((id) => cfg(id)), cfg(99)]
    expect(candidates(all, all[0])).toEqual([])
  })

  it('move an entry by one place and stay put at the ends', () => {
    expect(moved([1, 2, 3], 2, -1)).toEqual([1, 3, 2])
    expect(moved([1, 2, 3], 0, -1)).toEqual([1, 2, 3])
    expect(moved([1, 2, 3], 2, 1)).toEqual([1, 2, 3])
    expect(without([1, 2, 3], 1)).toEqual([1, 3])
  })
})

describe('the context window field', () => {
  it('reads empty as unset, a whole number as it is and anything else as wrong', () => {
    expect(contextTokensValue('')).toBeUndefined()
    expect(contextTokensValue(' 128,000 ')).toBe(128000)
    for (const bad of ['0', '-5', '1.5', 'abc', String(CONTEXT_TOKENS_MAX + 1)]) expect(contextTokensValue(bad)).toBeNull()
    expect(contextTokensValue(String(CONTEXT_TOKENS_MAX))).toBe(CONTEXT_TOKENS_MAX)
  })
})

describe('the screen of the lists', () => {
  const i18n = i18next.createInstance()
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  })
  const draw = (configs: ModelConfigResponse[]) => renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, createElement(ModelFallbacks, { configs }))))

  it('draws nothing with fewer than two enabled models', () => {
    expect(draw([cfg(1)])).toBe('')
  })

  it('shows each enabled model with its list in order, and a choice of the others', () => {
    const html = draw([cfg(1, { fallbacks: [3, 2] }), cfg(2), cfg(3)])
    expect(html).toContain('data-testid="model-fallbacks"')
    expect(html.indexOf('model-fallbacks-1-item-3')).toBeLessThan(html.indexOf('model-fallbacks-1-item-2'))
    expect(html).toContain('No next model: a refused call fails.') // models 2 and 3 have none
    expect(html).toContain('data-testid="model-fallbacks-2-select"')
    expect(html).not.toContain('data-testid="model-fallbacks-1-select"') // nothing left to add to model 1
  })

  it('says of a listed Claude subscription that calls with tools skip it', () => {
    const said = 'calls with tools'
    expect(draw([cfg(1, { fallbacks: [2] }), cfg(2), cfg(3)])).not.toContain(said)
    expect(draw([cfg(1, { fallbacks: [2] }), cfg(2, { provider: 'claude-code' }), cfg(3)])).toContain(said)
  })
})
