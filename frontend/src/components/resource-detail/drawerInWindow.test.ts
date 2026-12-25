import { mount } from '@/testing/renderTest'
import { act, createElement, type ReactNode } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { ResourceDetailContext, type ResourceDetailTarget } from '../ResourceDetailContext'
import ResourceDetailDrawer from '../ResourceDetailDrawer'
import ConfirmProvider from '../ConfirmProvider'
import { DockContext } from '../dock/DockContext'
import { DockWindowContext, type DockWindowFrame } from '../dock/DockWindowContext'
import { useWindowWrite } from './useWindowWrite'
import { consoleModule } from '@/modules/console/contract'

// The details drawn in a Dock window and the drawer they are pinned from. The drawer is the real one; its header, editor
// and the window's frame are stand-ins that give the test their handlers.

type Edit = { text: string; opened: string }
const got = vi.hoisted(() => ({
  header: null as null | { onPin?: () => void; onTabChange: (tab: string) => void; tab: string },
  editor: null as null | { initialEdit?: Edit; onEditChange: (edit: Edit | null) => void; onDirtyChange: (dirty: boolean) => void },
  reads: [] as string[],
}))

vi.mock('@/services/api', async (original) => ({ ...(await original<typeof import('@/services/api')>()), api: new Proxy({}, { get: (_t, name) => () => { got.reads.push(String(name)); return Promise.resolve({}) } }) }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: () => null }))
vi.mock('@/components/ui/PanelFrame', () => ({ default: ({ children }: { children: ReactNode }) => createElement('aside', { role: 'dialog' }, children) }))
vi.mock('./ResourceDetailHeader', () => ({ ResourceDetailHeader: (p: NonNullable<typeof got.header>) => { got.header = p; return null } }))
vi.mock('../YamlEditor', () => ({ default: (p: NonNullable<typeof got.editor>) => { got.editor = p; return null } }))
vi.mock('./ConfigStorageInfo', () => ({ default: () => null }))
vi.mock('./ConfigMapInfo', () => ({ default: () => null }))
vi.mock('./PolicyViolations', () => ({ default: () => null }))
vi.mock('./useResourceYaml', () => ({
  useResourceYaml: () => ({ yamlData: { yaml: '' }, yamlLoading: false, yamlFetching: false, yamlError: null, setYamlRefreshNonce: () => {}, isYamlDirty: false, setIsYamlDirty: () => {},
    handleApplyYaml: () => {}, handlePreviewYaml: () => {}, invalidateAfterApply: () => {} }),
}))
vi.mock('@/hooks/useCanCreate', () => ({ useCanI: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: {} }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation',
    resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false },
  })
})

const openDetail = vi.fn(() => true)
const setDraft = vi.fn()
const setTab = vi.fn()
beforeEach(() => {
  setCurrentClusterRef('a')
  openDetail.mockClear()
  setDraft.mockClear()
  setTab.mockClear()
  got.reads = []
  got.editor = null
})

const target: ResourceDetailTarget = { kind: 'ConfigMap', namespace: 'shop', name: 'web' }
const frame = (over: Partial<DockWindowFrame> = {}): DockWindowFrame => ({ instance: 3, cluster: 'a', tab: 'info', setTab, draft: () => undefined, setDraft, actions: null, ...over })

function screen(inWindow: DockWindowFrame | null, child: ReactNode = createElement(ResourceDetailDrawer, { tabs: consoleModule.drawerTabs ?? [] }), selected = 'a', at = target) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
    createElement(ClusterContext.Provider, { value: { currentCluster: selected, setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
      createElement(ConfirmProvider, null,
        createElement(DockContext.Provider, { value: { openTerminal: () => false, openLogs: () => false, openDetail } },
          createElement(ResourceDetailContext.Provider, { value: { target: at, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
            createElement(DockWindowContext.Provider, { value: inWindow }, child)))))))
}

const drawn = (node: unknown, attribute: string, value: string): boolean => {
  const n = node as { attributes?: Record<string, string>; childNodes?: unknown[] }
  return n.attributes?.[attribute] === value || (n.childNodes ?? []).some((c) => drawn(c, attribute, value))
}

describe('the details in a Dock window', () => {
  it('are no dialog, have no Pin, and read what the drawer reads', async () => {
    const drawer = await mount(screen(null))
    await drawer.settle()
    expect(drawn(drawer.container, 'role', 'dialog')).toBe(true)
    expect(got.header!.onPin).toBeDefined()
    const fromDrawer = [...got.reads].sort()
    await drawer.unmount()
    got.reads = []
    const inWindow = await mount(screen(frame()))
    await inWindow.settle()
    expect(drawn(inWindow.container, 'role', 'dialog')).toBe(false)
    expect(drawn(inWindow.container, 'data-testid', 'dock-detail')).toBe(true)
    expect(got.header!.onPin).toBeUndefined()
    expect([...got.reads].sort()).toEqual(fromDrawer)
    // the requests one window of an object adds, where its row is not at hand
    expect(got.reads).toEqual(['getResourceJson'])
    await inWindow.unmount()
  })

  it('pins the object with the tab and what is being edited, and starts the drawer over unless refused', async () => {
    const view = await mount(screen(null))
    await act(async () => { got.header!.onTabChange('yaml') })
    await view.settle()
    await act(async () => { got.editor!.onEditChange({ text: 'a: 2', opened: 'a: 1' }) })
    openDetail.mockReturnValueOnce(false)
    await act(async () => { got.header!.onPin!() })
    expect(got.header!.tab).toBe('yaml')
    await act(async () => { got.header!.onPin!() })
    // the Dock closes the drawer (dockHost.test.ts); what the drawer held for this object is let go
    expect(got.header!.tab).toBe('info')
    expect(openDetail).toHaveBeenCalledWith('a', { kind: 'ConfigMap', namespace: 'shop', name: 'web', param: 'ConfigMap/shop/web', api: '' }, 'yaml', { text: 'a: 2', opened: 'a: 1' })
    await view.unmount()
  })

  it('does not pin one object with the edit of another', async () => {
    const view = await mount(screen(null))
    await act(async () => { got.header!.onTabChange('yaml') })
    await view.settle()
    await act(async () => { got.editor!.onEditChange({ text: 'a: 2', opened: 'a: 1' }) })
    await act(async () => { got.header!.onTabChange('info') })
    await view.render(screen(null, undefined, 'a', { ...target, name: 'api' }))
    await view.settle()
    await act(async () => { got.header!.onPin!() })
    expect(openDetail).toHaveBeenLastCalledWith('a', expect.objectContaining({ name: 'api' }), 'info', null)
    await view.unmount()
  })

  it('keeps the edit of the object shown when the one moved away from answers late', async () => {
    const view = await mount(screen(null))
    await act(async () => { got.header!.onTabChange('yaml') })
    await view.settle()
    const late = got.editor!.onEditChange
    await view.render(screen(null, undefined, 'a', { ...target, name: 'api' }))
    await view.settle()
    await act(async () => { got.editor!.onEditChange({ text: 'b: 2', opened: 'b: 1' }) })
    await act(async () => { late(null) })
    await act(async () => { got.header!.onPin!() })
    expect(openDetail).toHaveBeenLastCalledWith('a', expect.objectContaining({ name: 'api' }), 'yaml', { text: 'b: 2', opened: 'b: 1' })
    await view.unmount()
  })

  it('opens on the YAML tab with the edit it was left with, and says what the editor says of it', async () => {
    const view = await mount(screen(frame({ draft: () => ({ text: 'a: 2', opened: 'a: 1' }) })))
    await view.settle()
    expect(got.header!.tab).toBe('yaml')
    expect(got.editor!.initialEdit).toEqual({ text: 'a: 2', opened: 'a: 1' })
    await act(async () => { got.editor!.onEditChange(null) })
    expect(setDraft).toHaveBeenLastCalledWith(null)
    await view.unmount()
  })

  it('send their writes to the window\'s cluster, and none while another is selected', async () => {
    const sent: (string | undefined)[] = []
    let send: ReturnType<typeof useWindowWrite>
    function Writes() {
      send = useWindowWrite()
      return null
    }
    const view = await mount(screen(frame({ cluster: 'b' }), createElement(Writes), 'a'))
    await expect(send!(async (c) => { sent.push(c) })).rejects.toThrow()
    setCurrentClusterRef('b')
    await send!(async (c) => { sent.push(c) })
    expect(sent).toEqual(['b'])
    await view.unmount()
  })
})
