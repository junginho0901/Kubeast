import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { ClusterIssue } from '@/services/api/types'
import { addDashboardsStrings } from '../strings'
import IssuesPanel from './IssuesPanel'
import type { SelfShown } from './listKinds'

// What the checks panel itself hands the frame for the chat, not only what issuesTold computes.

const told: SelfShown[] = []
vi.mock('./selfState', async (importOriginal) => ({
  ...await importOriginal<typeof import('./selfState')>(),
  useTell: (_: unknown, shown: SelfShown) => { told.push(shown) },
}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const unread: ClusterIssue = { id: 'Collector/nodes', severity: 'info', kind: 'Collector', name: 'nodes', message: 'nodes is forbidden' }
const node: ClusterIssue = { id: 'c1', severity: 'critical', kind: 'Node', name: 'n1' }
function draw(issues: ClusterIssue[], options: Record<string, unknown>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['dashboards', 'issues', 'c1', ''], { issues })
  told.length = 0
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(IssuesPanel as never, { panel: { kind: 'issues', options }, cluster: 'c1', active: true }))))
  return told.at(-1)
}

describe('what the checks panel tells the chat', () => {
  it('counts no unread list as an issue and names it, also past the cut', () => {
    expect(draw([unread], { severity: 'critical' })).toEqual({ state: 'shown', items: 0, issues_unread: ['nodes: nodes is forbidden'] })
    expect(draw([node, unread], { maxItems: 1 })).toEqual({ state: 'shown', items: 1, issues_unread: ['nodes: nodes is forbidden'] })
  })
})
