import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement, type ReactNode } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { api } from '@/services/api'
import { ResourceDetailContext, type ResourceDetailTarget } from '../ResourceDetailContext'
import ResourceDetailDrawer from '../ResourceDetailDrawer'
import ConfirmProvider from '../ConfirmProvider'
import { consoleModule } from '@/modules/console/contract'

// The drawer's questions belong to the object it shows: when it goes to another one (browser Back) or closes, an open
// question closes as Cancel does, and nothing it would have done happens. The drawer and the confirm window are the real
// ones; its header, editor and the window's frame are stand-ins that give the test their handlers.

const got = vi.hoisted(() => ({
  header: null as null | { onClose: () => void; onTabChange: (tab: string) => void },
  editor: null as null | { onApply: (yaml: string, opened: string) => Promise<boolean>; onDirtyChange: (dirty: boolean) => void },
  window: null as unknown,
  applied: vi.fn(),
  argo: true,
  told: null as unknown,
}))

vi.mock('@/components/ui/Dialog', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    Dialog: ({ title, testId }: { title: string; testId?: string }) => {
      useLayoutEffect(() => {
        if (testId !== 'confirm-dialog') return
        got.window = title
        return () => { got.window = null }
      })
      return null
    },
  }
})
vi.mock('@/components/ui/PanelFrame', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('./ResourceDetailHeader', () => ({ ResourceDetailHeader: (p: NonNullable<typeof got.header>) => { got.header = p; return null } }))
vi.mock('../YamlEditor', () => ({ default: (p: NonNullable<typeof got.editor>) => { got.editor = p; return null } }))
vi.mock('./ConfigStorageInfo', () => ({ default: () => null }))
vi.mock('./PolicyViolations', () => ({ default: () => null }))
vi.mock('./NamespaceInfo', () => ({ default: () => null }))
vi.mock('./useResourceYaml', async () => {
  const { useState } = await import('react')
  return {
    useResourceYaml: () => {
      const [isYamlDirty, setIsYamlDirty] = useState(false)
      return { yamlData: { yaml: '' }, yamlLoading: false, yamlFetching: false, yamlError: null, setYamlRefreshNonce: () => {}, isYamlDirty, setIsYamlDirty,
        handleApplyYaml: got.applied, handlePreviewYaml: () => {}, invalidateAfterApply: () => {} }
    },
  }
})
vi.mock('./drawerFocus', () => ({ useDrawerFocus: () => () => {} }))
vi.mock('@/hooks/useCanCreate', () => ({ useCanI: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: { source?: string } | null) => { if (s?.source === 'ResourceDetailDrawer') got.told = s } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { gitops: { argocd: { enabled: got.argo, mode: 'warn', trackingAnnotation: 'argocd.argoproj.io/tracking-id' } } } }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  setCurrentClusterRef('a')
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation',
    resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false },
  })
})

const object = (name: string): ResourceDetailTarget => ({ kind: 'ConfigMap', namespace: 'shop', name,
  rawJson: { apiVersion: 'v1', metadata: { name, namespace: 'shop', annotations: { 'argocd.argoproj.io/tracking-id': `web:/ConfigMap:shop/${name}` } } } })
const close = vi.fn()
const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })

function screen(target: ResourceDetailTarget | null) {
  return createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
    createElement(ClusterContext.Provider, { value: { currentCluster: 'a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
      createElement(ConfirmProvider, null,
        createElement(ResourceDetailContext.Provider, { value: { target, open: () => {}, close, goBack: () => {}, canGoBack: true } },
          createElement(ResourceDetailDrawer, { tabs: consoleModule.drawerTabs ?? [] }))))))
}

async function onYamlTab(target = object('web')): Promise<Mounted> {
  const view = await mount(screen(target))
  await act(async () => { got.header!.onTabChange('yaml') })
  await view.settle()
  return view
}

beforeEach(() => { close.mockClear(); got.applied.mockClear() })

describe('the drawer\'s questions and the object it shows', () => {
  it.each([['another object', object('api')], ['closed', null]])('Unsaved YAML closes as Cancel when the drawer is %s', async (_, next) => {
    const view = await onYamlTab()
    await act(async () => { got.editor!.onDirtyChange(true) })
    await act(async () => { got.header!.onClose() })
    await view.settle()
    expect(got.window).toBe('Unsaved YAML')
    await view.render(screen(next))
    await view.settle()
    expect(got.window).toBeNull()
    expect(close).not.toHaveBeenCalled()
    await view.unmount()
  })

  it('asks the Argo CD question for a Namespace, whose own view loads it', async () => {
    const read = vi.spyOn(api, 'getResourceJson').mockResolvedValue({ apiVersion: 'v1', kind: 'Namespace',
      metadata: { name: 'shop', annotations: { 'argocd.argoproj.io/tracking-id': 'web:/Namespace:argocd/shop' } } })
    const view = await onYamlTab({ kind: 'Namespace', name: 'shop', rawJson: { name: 'shop' } })
    await act(async () => { void got.editor!.onApply('a: 1', 'a: 0') })
    await view.settle()
    expect(got.window).toBe('Managed by Argo CD')
    await view.unmount()
    read.mockRestore()
  })

  it('tells the chat the same of a Namespace with Argo CD on as with it off', async () => {
    const read = vi.spyOn(api, 'getResourceJson').mockResolvedValue({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'shop' } })
    const told = async (argo: boolean) => {
      got.argo = argo
      client.clear()
      const view = await mount(screen({ kind: 'Namespace', name: 'shop', rawJson: { name: 'shop' } }))
      await view.settle()
      const said = got.told
      await view.unmount()
      return said
    }
    const off = await told(false)
    const on = await told(true)
    expect(read).toHaveBeenCalled()
    expect(on).toEqual(off)
    read.mockRestore()
  })

  it('the Argo CD question closes as Cancel and nothing is applied', async () => {
    const view = await onYamlTab()
    let applied: boolean | undefined
    await act(async () => { void got.editor!.onApply('a: 1', 'a: 0').then((ok) => { applied = ok }) })
    await view.settle()
    expect(got.window).toBe('Managed by Argo CD')
    await view.render(screen(object('api')))
    await view.settle()
    expect(got.window).toBeNull()
    expect(applied).toBe(false)
    expect(got.applied).not.toHaveBeenCalled()
    await view.unmount()
  })
})
