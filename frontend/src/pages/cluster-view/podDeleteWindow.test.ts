import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { NodeBoxRow } from '@/services/api'
import { PodDeleteModal } from './PodDeleteModal'

// Cluster View's Delete pod window opened on the title row's close button and named no description, as the shared
// confirm window did before it opened on Cancel. It now opens on Cancel, the action that changes nothing, and names its
// question as its description (W3C APG Dialog: a screen reader says it with the title and the focused button).

vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const pod = (namespace: string, name: string, labels: Record<string, string> = {}) =>
  ({ name, namespace, node_name: 'n1', pod_ip: '', status: 'Running', phase: 'Running', restart_count: 0, created_at: '', labels, health: 'ok', health_reason: '' }) as NodeBoxRow
const render = (row: NodeBoxRow) => renderToStaticMarkup(createElement(I18nextProvider, { i18n },
  createElement(PodDeleteModal, { pod: row, force: false, error: null, isDeleting: false, onForceChange: () => {}, onClose: () => {}, onConfirm: () => {} })))
const describedBy = (html: string) => html.match(/<div role="dialog" aria-modal="true" aria-labelledby="[^"]+" aria-describedby="([^"]+)"/)?.[1]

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
})
