import { afterEach, describe, expect, it, vi } from 'vitest'

// A terminal goes to the cluster its window opened on, whatever cluster the screen has selected since: the first socket,
// a Reconnect and the one try it gets by itself.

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
vi.mock('@/services/auth', () => ({ handleUnauthorized: () => {} }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/utils/colorMode', () => ({ useColorMode: () => 'default', getColorMode: () => 'default', terminalContrast: () => 1 }))

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { propsOf, walk, type FakeNode } from '@/testing/fakeDom'
import { RECONNECT_AGAIN_MS } from '@/utils/serverShutdown'
import NodeShellTerminal from '@/components/NodeShellTerminal'
import PodDebugTerminal from '@/components/PodDebugTerminal'
import PodExecTerminal from '@/components/PodExecTerminal'

class Socket {
  static all: Socket[] = []
  static OPEN = 1
  static CONNECTING = 0
  readyState = 1
  binaryType = ''
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onerror?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  constructor(public url: string) { Socket.all.push(this) }
  send() {}
  close() {}
}

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  Socket.all = []
  setCurrentClusterRef('')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function open(element: ReactElement) {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  Object.assign(window.location, { protocol: 'http:', host: 'kubeast.test' })
  setCurrentClusterRef('b') // the screen has moved on since the window was asked for
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  act(() => root!.render(element))
  return container
}

const clusters = () => Socket.all.map((s) => new URL(s.url).searchParams.get('cluster'))

describe('a terminal and the cluster it opened on', () => {
  const reconnecting: [string, ReactElement][] = [
    ['exec', createElement(PodExecTerminal, { clusterId: 'a', podName: 'p', namespace: 'ns', container: 'c', onClose: () => {} })],
    ['attach', createElement(PodExecTerminal, { clusterId: 'a', podName: 'p', namespace: 'ns', container: 'c', mode: 'attach', onClose: () => {} })],
    ['node shell', createElement(NodeShellTerminal, { clusterId: 'a', nodeName: 'n', onClose: () => {} })],
  ]
  it.each(reconnecting)('%s: the first socket, a Reconnect and its own second try all go there', (_name, element) => {
    const container = open(element)
    act(() => {
      Socket.all[0].onmessage!({ data: 'hello' })
      Socket.all[0].onclose!({ code: 1006, reason: '' })
    })
    const reconnect = walk(container).find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Reconnect')!
    act(() => { propsOf(reconnect).onClick() })
    act(() => { Socket.all[1].onclose!({ code: 1006, reason: '' }) })
    act(() => { vi.advanceTimersByTime(RECONNECT_AGAIN_MS) })
    expect(clusters()).toEqual(['a', 'a', 'a'])
  })

  it('debug: its socket goes there', () => {
    open(createElement(PodDebugTerminal, { clusterId: 'a', podName: 'p', namespace: 'ns', target: 'c', image: 'i', onClose: () => {} }))
    expect(clusters()).toEqual(['a'])
  })

  it('none of them reads the selected cluster', () => {
    const sources = import.meta.glob(['/src/components/PodExecTerminal.tsx', '/src/components/PodDebugTerminal.tsx', '/src/components/NodeShellTerminal.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    expect(Object.keys(sources)).toHaveLength(3)
    for (const [path, source] of Object.entries(sources)) expect(source, path).not.toMatch(/getCurrentClusterID|useCluster\b|clusterRef/)
  })
})
