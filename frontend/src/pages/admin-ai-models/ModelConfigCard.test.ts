import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { ModelConfigResponse } from '@/services/api'
import ModelConfigCard from './ModelConfigCard'

// A model that is off still has a description to read and an Edit and a Delete to press.

vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const card = (fields: Partial<ModelConfigResponse>, isEditing = false) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ModelConfigCard, {
  cfg: { id: 1, name: 'm', provider: 'openai', model: 'x', enabled: true, is_default: false, used_for: [], api_key_env: 'FAKE_KEY_VARIABLE', ...fields } as ModelConfigResponse,
  isEditing,
  onEdit: () => {},
  onCancelEdit: () => {},
  onDelete: () => {},
  activateMutation: { isPending: false, mutate: () => {} } as never,
})))
const outer = (html: string) => /^<div class="([^"]*)"/.exec(html)?.[1] ?? ''
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>/g)].map(([tag]) => ({ cls: / class="([^"]*)"/.exec(tag)?.[1] ?? '', title: / title="([^"]*)"/.exec(tag)?.[1] ?? '' }))

describe('a model card that is off', () => {
  it('says Disabled on a neutral card and keeps its text at full strength', () => {
    const html = card({ enabled: false })
    expect(html).toContain('>Disabled<')
    // the card itself carries no state colour and is not dimmed; the on/off and in-use marks are what differ
    expect(outer(html).split(' ')).toContain('card')
    expect(outer(html)).not.toMatch(/(^|\s)(bg|border|ring)-|opacity/)
    expect(html).not.toContain('bg-bg-positive-solid')
    const on = card({ used_for: ['chat'] })
    expect(on).not.toContain('>Disabled<')
    expect(on).toContain('bg-bg-positive-solid')
    expect(outer(on)).toBe(outer(html))
  })
})

describe("a model card's actions", () => {
  it('are the shared row buttons with their names, the delete one in its red', () => {
    const html = card({})
    expect(buttons(html)).toEqual([
      { cls: 'btn-row', title: 'Set as active' },
      { cls: 'btn-row', title: 'Edit' },
      { cls: 'btn-row-danger', title: 'Delete' },
    ])
    expect(html).toContain('Activate</button>')
    expect(html).not.toContain('emerald-500/10')
  })

  it('keep the edit button marked while its form is open', () => {
    const edit = buttons(card({}, true)).find((b) => b.title === 'Close edit')
    expect(edit?.cls).toBe('btn-row')
    expect(card({}, true)).toContain('aria-pressed="true"')
  })
})
