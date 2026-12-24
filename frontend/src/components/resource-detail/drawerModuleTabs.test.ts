import { createElement, lazy, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { FileText } from '@/components/ui/icons'
import en from '../../i18n/locales/en.json'
import { ResourceDetailContext, type ResourceDetailTarget } from '../ResourceDetailContext'
import ResourceDetailDrawer from '../ResourceDetailDrawer'
import { ConfirmContext } from '@/services/confirm'
import { consoleModule } from '@/modules/console/contract'
import type { DrawerTab, DrawerTabAccess, DrawerTabContext } from '@/modules/contract'
import { obsSourcesOf } from '@/utils/obsSources'

// A tab a module puts in the resource drawer's row is there only where its `when` says yes for the object, from what the
// shell gives (`access`): with none given, or a no, the row is Info and YAML as before.

vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('./ClusterRoleInfo', () => ({ default: () => null }))
vi.mock('./PolicyViolations', () => ({ default: () => null }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation', resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false } })
})

const asked: DrawerTabContext[] = []
const tab: DrawerTab = {
  id: 'mine', defaultLabel: 'Mine', icon: FileText, order: 15,
  when: (ctx) => { asked.push(ctx); return ctx.kind === 'ClusterRole' && ctx.can('mine.read') },
  panel: lazy(() => Promise.resolve({ default: () => createElement('p', null, 'the tab') })),
}
const obs = obsSourcesOf({ cluster: 'c', features: { prometheus: { enabled: true } }, prometheus: { available: true }, permissionsReady: true, can: () => true })
const access = (held: string[]): DrawerTabAccess => ({ obs, can: (p) => held.includes(p) })

const render = (el: ReactElement) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() }, el)))
const drawer = (target: ResourceDetailTarget, access?: DrawerTabAccess) =>
  render(createElement(ConfirmContext.Provider, { value: async () => true },
    createElement(ResourceDetailContext.Provider, { value: { target, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
      createElement(ResourceDetailDrawer, { tabs: [...(consoleModule.drawerTabs ?? []), tab].sort((a, b) => a.order - b.order), access }))))
const labels = (html: string) => [...html.matchAll(/aria-pressed="(?:true|false)"[^>]*>(?:<svg.*?<\/svg>)?([^<]+)</g)].map((m) => m[1])
const role = { kind: 'ClusterRole', name: 'cr' }

describe("a module's tab in the resource drawer", () => {
  it('is in the row, between Info and YAML by its order, where its `when` says yes', () => {
    expect(labels(drawer(role, access(['mine.read'])))).toEqual(['Info', 'Mine', 'YAML'])
  })

  it('is not in the row with no access given, or where `when` says no (another kind, a key missing)', () => {
    expect(labels(drawer(role))).toEqual(['Info', 'YAML'])
    expect(labels(drawer(role, access([])))).toEqual(['Info', 'YAML'])
    expect(labels(drawer({ kind: 'ConfigMap', name: 'x', namespace: 'a' }, access(['mine.read'])))).not.toContain('Mine')
  })

  it('asks `when` of the kind and namespace the drawer is on, and is never asked without access', () => {
    asked.length = 0
    drawer(role)
    expect(asked).toEqual([])
    drawer({ kind: 'ConfigMap', name: 'x', namespace: 'a' }, access([]))
    expect(asked.map((c) => [c.kind, c.namespace])).toEqual([['ConfigMap', 'a']])
  })
})
