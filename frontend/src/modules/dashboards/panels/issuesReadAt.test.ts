import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c' }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))

import type { Panel } from '../model'
import { addDashboardsStrings } from '../strings'
import IssuesPanel from './IssuesPanel'

it.each([[[{ id: 'Pod/x/p', severity: 'warning', kind: 'Pod', namespace: 'x', name: 'p', reason: 'R', message: 'm' }]], [[]]])('says when the shared issue check it shows was made, with %j', async (issues) => {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  const at = '2026-12-09T10:11:12Z'
  const client = new QueryClient()
  client.setQueryData(['dashboards', 'issues', 'c', ''], {
    window_minutes: 60, generated_at: at, issues,
  })
  const panel = { panel: { kind: 'issues' } as Panel, cluster: 'c', active: true, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1 }
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(IssuesPanel, panel))))
  expect(html).toContain(`Checked at ${new Date(at).toLocaleTimeString()}.`)
})
