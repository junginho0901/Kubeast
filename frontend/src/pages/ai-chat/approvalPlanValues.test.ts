import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import { ApprovalCard } from './ApprovalCard'

// The approval card of a dashboards builder's write shows what the check read of each query, in the panel's unit.
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

describe('the plan on an approval card', () => {
  it('shows the values the check read', () => {
    const plan = { panels: [{ id: 'm', title: 'Memory', kind: 'stat', unit: 'bytes', queries: [{ refId: 'A', store: 'prometheus', expr: 'x', check: 'ok', series: 1, now: [{ labels: { pod: 'web-1' }, value: 536870912 }] }] }] }
    const card = createElement(ApprovalCard, { approvalId: 'a1', tool: 'dashboards_create', initialStatus: 'pending', plan })
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, card))).replaceAll('<!-- -->', '')
    expect(html).toContain('The check read: web-1 512 MiB')
  })
})
