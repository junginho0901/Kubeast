import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import { ResourceDetailContext, type ResourceDetailTarget } from '../ResourceDetailContext'
import ResourceDetailDrawer from '../ResourceDetailDrawer'
import { ConfirmContext } from '@/services/confirm'
import { consoleModule } from '@/modules/console/contract'

// The drawer's Delete window opened on the title row's close button and named no description, as the shared confirm
// window did before it opened on Cancel. It now opens on Cancel, the action that changes nothing — on Close when the
// cluster refuses the delete — and names its message as its description (W3C APG Dialog: a screen reader says it with
// the title and the focused button).

vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('./PolicyViolations', () => ({ default: () => null }))
// the window open, as a press on the drawer's Delete leaves it
vi.mock('./useResourceDelete', () => ({
  useResourceDelete: () => ({ deleteDialogOpen: true, setDeleteDialogOpen: () => {}, deleteError: null, setDeleteError: () => {}, deleteObject: () => {}, deletePending: false, pdb: null, evictRefusal: null }),
}))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation',
    resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false },
  })
})

const drawer = (target: ResourceDetailTarget) => renderToStaticMarkup(createElement(I18nextProvider, { i18n },
  createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
    createElement(ConfirmContext.Provider, { value: async () => true },
      createElement(ResourceDetailContext.Provider, { value: { target, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
        createElement(ResourceDetailDrawer, { tabs: consoleModule.drawerTabs ?? [] }))))))
// the Delete window's markup, from its frame to the end (the drawer is a dialog too)
const deleteWindow = (html: string) => html.slice(html.lastIndexOf('<div', html.indexOf('data-testid="delete-dialog"')))
const describedBy = (html: string) => deleteWindow(html).match(/^<div role="dialog" aria-modal="true" aria-labelledby="[^"]+" aria-describedby="([^"]+)" data-testid="delete-dialog"/)?.[1]
const opensOn = (html: string) => deleteWindow(html).match(/<button[^>]*data-initial-focus=""[^>]*>([^<]*)<\/button>/)?.[1]
const text = (html: string, id: string) => html.match(new RegExp(`<p id="${id}"[^>]*>(.*?)</p>`))?.[1].replace(/&quot;/g, '"')

describe('the drawer\'s Delete window says what it asks', () => {
  it('is described by its question and opens on Cancel', () => {
    const html = drawer({ kind: 'ConfigMap', namespace: 'shop', name: 'web-config', rawJson: { metadata: { name: 'web-config', namespace: 'shop', annotations: {} } } })
    const id = describedBy(html)
    expect(id).toBeTruthy()
    expect(text(html, id!)).toBe('Are you sure you want to delete ConfigMap "web-config" in "shop"?')
    expect(opensOn(html)).toBe('Cancel')
    expect(deleteWindow(html).match(/data-initial-focus/g)).toHaveLength(1)
  })

  it('a delete the cluster refuses: described by the refusal and opens on Close, its one button', () => {
    const html = drawer({ kind: 'Namespace', name: 'default', rawJson: { metadata: { name: 'default', annotations: {} } } })
    const id = describedBy(html)
    expect(id).toBeTruthy()
    expect(text(html, id!)).toBe('Kubernetes does not allow deleting Namespace "default".')
    expect(opensOn(html)).toBe('Close')
    expect(deleteWindow(html).match(/data-initial-focus/g)).toHaveLength(1)
  })
})
