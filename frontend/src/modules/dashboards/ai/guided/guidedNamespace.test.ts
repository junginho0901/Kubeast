import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { AlertInboxDetail } from '@/services/api/alertInbox'
import GuidedChecks from './GuidedChecks'

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'on' }))
vi.mock('./GuidedView', () => ({ default: () => createElement('div', { 'data-testid': 'guided' }), GuidedFirst: () => null }))

const shown = (labels: Record<string, string>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
  createElement(GuidedChecks, { alert: { id: 'x', cluster: 'a', alertname: 'A', labels, starts_at: '2026-12-22T00:00:00Z', resolved_at: null } as unknown as AlertInboxDetail })))

describe('the guided checks of an alert whose namespace label the scrape moved', () => {
  it('check the object\'s namespace', () => {
    // a rule that keeps only the exported name has no `namespace` label
    expect(shown({ exported_namespace: 'shop', deployment: 'web' })).toContain('data-testid="guided"')
  })
})
