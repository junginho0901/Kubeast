import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { NodeBoxRow } from '@/services/api'
import { PodDeleteModal } from './PodDeleteModal'

// Cluster View's Delete pod window opened on the title row's close button and named no description, as the shared
// confirm window did before it opened on Cancel. It now opens on Cancel, the action that changes nothing, and names its
// question as its description (W3C APG Dialog: a screen reader says it with the title and the focused button).

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const pod = (namespace: string, name: string, labels: Record<string, string> = {}, status = 'Running') =>
  ({ name, namespace, node_name: 'n1', pod_ip: '', status, phase: 'Running', restart_count: 0, created_at: '', labels, health: 'ok', health_reason: '' }) as NodeBoxRow
const render = (row: NodeBoxRow, over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
  createElement(I18nextProvider, { i18n },
    createElement(PodDeleteModal, { pod: row, error: null, isDeleting: false, pdb: null, evictRefusal: null, onClose: () => {}, onConfirm: () => {}, ...over }))))
const describedBy = (html: string) => html.match(/<div role="alertdialog" aria-modal="true" aria-labelledby="[^"]+" aria-describedby="([^"]+)"/)?.[1]

describe('Cluster View\'s Delete pod window says what it asks', () => {
  it('is described by its question and opens on Cancel', () => {
    const html = render(pod('shop', 'web-0'))
    const id = describedBy(html)
    expect(id).toBeTruthy()
    expect(html.match(new RegExp(`<p id="${id}"[^>]*>(.*?)</p>`))?.[1].replace(/<[^>]+>/g, '')).toBe('Delete pod web-0?')
    expect(html.match(/<button[^>]*data-initial-focus=""[^>]*>([^<]*)<\/button>/)?.[1]).toBe('Cancel')
    expect(html.match(/data-initial-focus/g)).toHaveLength(1)
  })

  it('a pod that asks for its name before the delete still opens on Cancel', () => {
    const html = render(pod('kube-system', 'coredns-0'))
    expect(html).toContain('data-testid="type-to-confirm"')
    expect(describedBy(html)).toBeTruthy()
    expect(html.match(/<button[^>]*data-initial-focus=""[^>]*>([^<]*)<\/button>/)?.[1]).toBe('Cancel')
  })

  it('the way is chosen in the window: Delete first, Evict beside it, and no force box on a running pod', () => {
    const html = render(pod('shop', 'web-0'))
    expect(html).toContain('data-testid="pod-mode-delete"')
    expect(html).toContain('data-testid="pod-mode-evict"')
    expect(html).not.toContain('force-delete-checkbox')
    expect(html).not.toContain('pod-mode-force')
    expect(html.match(/<input[^>]*data-testid="pod-mode-delete"[^>]*>/)?.[0]).toContain('checked')
  })

  it('a pod stuck Terminating offers Force delete in place of Evict', () => {
    const html = render(pod('shop', 'web-0', {}, 'Terminating'))
    expect(html).toContain('data-testid="pod-mode-force"')
    expect(html).not.toContain('pod-mode-evict')
  })

  it('a refusal kept from an Evict is told in the window: Delete does not check budgets', () => {
    const html = render(pod('shop', 'web-0'), { pdb: { message: 'The disruption budget web-pdb needs 2 healthy pods and has 2 currently', pdb: 'web-pdb' } })
    // the way chosen is Delete until the person picks Evict again, so the line says what Delete does not do
    expect(html).toContain('data-testid="pod-delete-skips-pdb"')
  })
})
