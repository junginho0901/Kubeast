import { afterEach, describe, expect, it, vi } from 'vitest'

// A node shell opened from the Node drawer keeps the node shell settings it opened with, on its socket and on a Reconnect.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options = {}
    loadAddon() {}
    open() {}
    write() {}
    writeln() {}
    focus() {}
    dispose() {}
    attachCustomKeyEventHandler() {}
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('react-i18next', () => {
  // the node shell gives its fallback as a string, the others as defaultValue
  const t = (key: string, o?: string | { defaultValue?: string }) => (typeof o === 'string' ? o : o?.defaultValue ?? key)
  return { useTranslation: () => ({ t }) }
})
vi.mock('@/services/auth', () => ({ handleUnauthorized: () => {}, onSessionChange: () => {}, holdsUnsaved: () => () => {} }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
// the Dock's log windows are not this test's: their view would bring the API client in
vi.mock('@/components/logs/PodLogView', () => ({ default: () => null }))
vi.mock('@/utils/colorMode', () => ({ useColorMode: () => 'default', getColorMode: () => 'default', terminalContrast: () => 1 }))
// what the Dock and the node drawer's buttons read besides
const list = vi.hoisted(() => ({ data: [{ id: 'a', display_name: 'A' }] }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => list }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: {} }) }))
vi.mock('@/utils/features', () => ({ nodeShellOff: () => false }))
vi.mock('@/components/ui/Dialog', async () => {
  const { createElement } = await import('react')
  return { Dialog: ({ children, footer }: { children?: unknown; footer?: unknown }) => createElement('div', null, children as never, footer as never) }
})
vi.mock('@/components/ActionFailure', () => ({ ActionFailure: () => null }))
vi.mock('@/components/resource-detail/DetailCommon', () => ({ Tx: () => null }))
vi.mock('@/components/resource-detail/useDetailLabel', () => ({ useDetailLabel: () => (s: string) => s }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { DockHost } from '@/components/dock/DockHost'
import { DockProvider } from '@/components/dock/DockProvider'
import { ClusterContext } from '@/contexts/ClusterContext'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { saveNodeShellSettings, useNodeShellSettings } from '@/services/nodeShellSettings'
import { FakeNode, propsOf, walk } from '@/testing/fakeDom'
import NodeActions from './NodeActions'

// the focus and the Dock's height on the root element, which the fake DOM has none of
Object.assign(FakeNode.prototype, { focus() {} })
Object.assign(document.documentElement, { style: { setProperty() {}, removeProperty() {} } })

class Socket {
  static all: Socket[] = []
  static OPEN = 1
  static CONNECTING = 0
  readyState = 1
  binaryType = ''
  closed = false
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onerror?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  constructor(public url: string) { Socket.all.push(this) }
  send() {}
  close() { this.closed = true }
}

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  Socket.all = []
  setCurrentClusterRef('')
  vi.unstubAllGlobals()
})

describe('a node shell in the Dock and the settings it opened with', () => {
  // the image each draw of the drawer's buttons read
  const seen: string[] = []

  function Node() {
    const nodeShellSettings = useNodeShellSettings()
    seen.push(nodeShellSettings.linuxImage)
    const data = { nodeDescribe: {}, cordonMut: {}, uncordonMut: {}, drainMut: {}, drainStatus: 'idle', isDrainMut: false, nodeShellSettings, isLinuxNode: true }
    return createElement(NodeActions, { name: 'n', tr: (_k: string, fb: string) => fb, data: data as unknown as Parameters<typeof NodeActions>[0]['data'] })
  }

  it('keeps its one socket when the settings change, and reconnects with what it opened with', async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } })
    vi.stubGlobal('WebSocket', Socket)
    Object.assign(window.location, { protocol: 'http:', host: 'kubeast.test' })
    setCurrentClusterRef('a')
    saveNodeShellSettings({ isEnabled: true, namespace: 'shells', linuxImage: 'img:1' })
    const container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    act(() => root!.render(createElement(ClusterContext.Provider,
      { value: { currentCluster: 'a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
      createElement(DockProvider, { personId: 'u1', children: [createElement(Node, { key: 'n' }), createElement(DockHost, { key: 'h', kiosk: false })] }))))
    const button = (label: string) => walk(container).find((n) => n.nodeName === 'BUTTON' && n.textContent === label)!
    const opening = (at: number) => {
      const query = new URL(Socket.all[at].url).searchParams
      return [query.get('namespace'), query.get('image')]
    }

    await act(async () => { propsOf(button('Debug')).onClick() })
    await act(async () => { await import('@/components/dock/DockBody') })
    await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))

    act(() => saveNodeShellSettings({ isEnabled: true, namespace: 'other', linuxImage: 'img:2' }))
    await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
    expect(seen[seen.length - 1]).toBe('img:2')
    expect(Socket.all).toHaveLength(1)
    expect(Socket.all[0].closed).toBe(false)
    expect(opening(0)).toEqual(['shells', 'img:1'])

    act(() => {
      Socket.all[0].onmessage!({ data: 'hello' })
      Socket.all[0].onclose!({ code: 1006, reason: '' })
    })
    act(() => { propsOf(button('Reconnect')).onClick() })
    expect(Socket.all).toHaveLength(2)
    expect(opening(1)).toEqual(['shells', 'img:1'])
  })
})
