import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import restart from '@/components/resource-detail/workload-actions/WorkloadActionDialog.tsx?raw'
import clusters from '@/pages/admin/Clusters.tsx?raw'
import stores from '@/pages/admin/ClusterStores.tsx?raw'
import WorkloadDialogs from '@/components/resource-detail/workload-info/WorkloadDialogs'
import UninstallModal from '@/pages/helm/modals/UninstallModal'

// A window that asks before a change opens on Cancel and is described by words that are in it (W3C APG Alert Dialog).
// Drain: node-info/drainWiring.test.ts.

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const render = (child: ReactNode) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
  createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, child))))
const described = (html: string) => {
  const id = html.match(/<div role="alertdialog"[^>]*aria-describedby="([^"]+)"/)?.[1]
  return html.match(new RegExp(`<(p|span) id="${id}"[^>]*>(.*?)</\\1>`))?.[2]
}
const focused = (html: string) => [...html.matchAll(/<button[^>]*data-initial-focus=""[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])

describe('a confirm window opens on Cancel and is described', () => {
  it('Run now', () => {
    const html = render(createElement(WorkloadDialogs, {
      target: 'CronJob ns/job', workload: { namespace: 'ns', name: 'job', kind: 'CronJob' }, triggerToast: null, dismissToast: () => {},
      triggerDialogOpen: true, setTriggerDialogOpen: () => {}, triggerMut: { isPending: false, mutate: () => {} },
      rollbackDialogOpen: false,
    } as any))
    expect(described(html)).toBe('Run a Job from this CronJob now?')
    expect(focused(html)).toEqual(['Cancel'])
  })

  it('Helm uninstall: no count before the preview answers', () => {
    const html = render(createElement(UninstallModal, { namespace: 'ns', name: 'web', onClose: () => {} }))
    expect(described(html)).toBe(en.helmReleaseDetail.uninstall.warningReading)
    expect(focused(html)).toEqual(['Cancel'])
  })

  // these three open from the state of a whole page: their source is read
  it.each([
    ['restart', restart, "describedBy={action === 'restart' ? questionId : undefined}", /questionId=\{questionId\}/],
    ['remove cluster', clusters, 'describedBy={questionId}', /<p id=\{questionId\}/],
    ['delete store', stores, 'describedBy={questionId}', /id=\{questionId\}/],
  ])('%s', (_name, source, describedBy, words) => {
    expect(source).toContain(describedBy)
    expect(source).toMatch(words)
    expect(source.match(/data-initial-focus/g)).toHaveLength(1)
  })
})
