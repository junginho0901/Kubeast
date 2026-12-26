import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { alertTargetUnsure } from '@/utils/alertInbox'
import { exporterPod } from '@/utils/scrapeLabels'
import SilenceModal from './SilenceModal'

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))

const POD = 'kps-prometheus-node-exporter-x7k2p'
const EXPORTER = { job: 'node-exporter', instance: '10.0.0.7:9100', namespace: 'monitoring', pod: POD }

async function windowOf(initial: Record<string, string>, pod: string | undefined) {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(SilenceModal, { initial, maxHours: 24, exporterPod: pod, onClose: () => {} }))))
}

describe("a silence that asks the exporter's own Pod", () => {
  it('says it ends when that Pod is replaced', async () => {
    expect(exporterPod(EXPORTER)).toBe(POD)
    expect(await windowOf({ namespace: 'monitoring', pod: POD }, POD)).toContain('data-testid="silence-exporter-pod"')
  })

  it('says nothing where the Pod is not asked, or is not an exporter', async () => {
    expect(await windowOf({ namespace: 'monitoring' }, POD)).not.toContain('silence-exporter-pod')
    expect(exporterPod({ job: 'kube-state-metrics', namespace: 'shop', pod: 'cart-1', uid: '6f1c' })).toBeUndefined()
  })

  it('tells an alert whose labels name only the exporter from one that names nothing', () => {
    expect(alertTargetUnsure(EXPORTER)).toBe(true)
    expect(alertTargetUnsure({ alertname: 'Watchdog' })).toBe(false)
  })
})
