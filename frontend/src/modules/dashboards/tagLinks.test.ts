import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import DashboardLinks from './DashboardLinks'
import { addDashboardsStrings } from './strings'

// A link to the dashboards of a tag lists the other ones: the dashboard it is drawn on is left out.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const A = '123e4567-e89b-12d3-a456-426614174001'
const B = '123e4567-e89b-12d3-a456-426614174002'
const row = (id: string, title: string) => ({ id, title, name: title, folder: '', tags: ['k8s'], scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u', version: 1, updated_at: '2026-12-01T00:00:00Z' })

function draw(selfId: string): string {
  const qc = new QueryClient()
  qc.setQueryData(['dashboards', 'list', '', ['k8s']], { items: [row(A, 'Alpha board'), row(B, 'Beta board')], total: 2, more: false })
  const view = { range: { from: 'now-1h', to: 'now' }, params: new URLSearchParams() }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n },
    createElement(DashboardLinks, { links: [{ url: '', title: 'Related', type: 'dashboards', tags: ['k8s'] }], view, cluster: 'c1', selfId })))))
}

describe('a link to the dashboards of a tag', () => {
  it('lists the other dashboards and not the one it is on', () => {
    const out = draw(A)
    expect(out).toContain('Beta board')
    expect(out).not.toContain('Alpha board')
  })

  it('lists every one when it is drawn on none of them', () => {
    const out = draw('')
    expect(out).toContain('Alpha board')
    expect(out).toContain('Beta board')
  })
})
