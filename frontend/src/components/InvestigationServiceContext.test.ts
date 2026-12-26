import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import type { Investigation, InvestigationServiceContext } from '@/services/api/investigations'
import { reportLayer } from '@/utils/investigationResult'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))

import InvestigationReportModal from './InvestigationReportModal'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const CONTEXT: InvestigationServiceContext = {
  target: { resource_type: 'deployments', namespace: 'shop', name: 'web' },
  owner: { value: 'root cause: <img onerror=x> [a](http://b)', source: 'annotation' },
  tier: { value: '1', source: 'label' },
  runbook: { value: 'https://wiki.example.com/web', source: 'annotation' },
  invalid: ['lifecycle'],
  read_at: '2026-12-26T02:00:00Z',
}

const report = (context?: InvestigationServiceContext) => ({
  id: 'inv-1', alertname: 'KubePodCrashLooping', cluster: 'self', namespace: 'shop', severity: 'warning', status: 'done',
  received_at: '2026-12-26T02:00:00Z', model: '', prompt_tokens: null, completion_tokens: null, iterations: 1, duration_ms: 1000,
  repeat_count: 0, error: '', report: '## Summary', labels: {}, annotations: {}, generator_url: '', alertmanager_url: '', tool_calls: [],
  ...(context ? { service_context: context } : {}),
}) as unknown as Investigation

const render = async (context?: InvestigationServiceContext, lng = 'en') => {
  await i18n.changeLanguage(lng)
  const qc = new QueryClient()
  qc.setQueryData(['investigations', 'one', 'inv-1'], report(context))
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(InvestigationReportModal, { id: 'inv-1', load: async () => report(context), onClose: () => {} }))))
}

describe("an investigation report's service context", () => {
  it('is its own labelled block above the report, the declared text drawn as text', async () => {
    const html = await render(CONTEXT)
    const at = html.indexOf('data-testid="investigation-service-context"')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(html.indexOf('data-testid="investigation-report"'))
    const block = html.slice(at, html.indexOf('data-testid="investigation-report"'))
    for (const words of ['Read from the object’s annotations', 'As of the investigation,', 'Target', 'shop/web (deployments)', 'Owner', 'Tier', 'from label', 'Not a valid value', 'href="https://wiki.example.com/web"']) {
      expect(block).toContain(words)
    }
    expect(block).toContain('root cause: &lt;img onerror=x&gt; [a](http://b)')
    expect(block).not.toContain('<img')
    expect(block.match(/<a /g)).toHaveLength(1) // the runbook
    expect(block).not.toContain('from annotation')
  })

  it('is absent without it, and keeps the screen name in Korean', async () => {
    expect(await render()).not.toContain('investigation-service-context')
    const html = await render(CONTEXT, 'ko')
    expect(html).toContain('Service context')
    expect(html).toContain('객체 어노테이션에서 읽음')
  })

  it('is not given to the floating chat', () => {
    expect(reportLayer(report(CONTEXT))).toEqual(reportLayer(report()))
  })
})
