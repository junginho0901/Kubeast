import { afterEach, describe, expect, it, vi } from 'vitest'

// What opens a terminal hands the Dock the cluster of the moment its button was pressed.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())

vi.mock('react-i18next', () => {
  const t = (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key
  return { useTranslation: () => ({ t }) }
})
vi.mock('@/components/ui/Dialog', async () => {
  const { createElement } = await import('react')
  return { Dialog: ({ children, footer }: { children?: unknown; footer?: unknown }) => createElement('div', null, children as never, footer as never) }
})
vi.mock('@/components/ui/Select', () => ({ default: () => null }))
vi.mock('@/components/ActionFailure', () => ({ ActionFailure: () => null }))
vi.mock('@/components/resource-detail/DetailCommon', () => ({ Tx: () => null }))
vi.mock('@/components/resource-detail/useDetailLabel', () => ({ useDetailLabel: () => (s: string) => s }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/useCanCreate', () => ({ useCanI: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { podDebug: { enabled: true, images: ['img'] } } }) }))
vi.mock('@/utils/features', () => ({ nodeShellOff: () => false }))
const view = vi.hoisted(() => {
  const it = {
    selectedPod: { name: 'p', namespace: 'ns', containers: [{ name: 'app' }] },
    execContainer: 'app', execCommand: '/bin/sh', closed: 0,
    closeDetailModal: (): void => { it.closed++ }, // called on its own: no `this`
    tr: (_k: string, fb: string) => fb,
  }
  return it
})
vi.mock('@/pages/cluster-view/ClusterViewContext', () => ({ useClusterView: () => view }))

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { DockContext, type DockApi } from '@/components/dock/DockContext'
import { ClusterContext } from '@/contexts/ClusterContext'
import { byTestId, propsOf, walk, type FakeNode } from '@/testing/fakeDom'
import NodeActions from '@/components/resource-detail/node-info/NodeActions'
import PodDebugSection from '@/components/resource-detail/pod-terminal/PodDebugSection'
import { PodTerminalPicker } from '@/components/resource-detail/pod-terminal/PodTerminals'
import { usePodTerminals } from '@/components/resource-detail/pod-terminal/usePodTerminals'
import { PodExecPanel } from '@/pages/cluster-view/PodExecPanel'
import podInfoSource from '@/components/resource-detail/PodInfo.tsx?raw'

let root: Root | null = null
let container: FakeNode
const opened: Parameters<DockApi['openTerminal']>[] = []
const dock: DockApi = { openTerminal: (...args) => { opened.push(args); return true }, openLogs: () => false, openDetail: () => false }
afterEach(() => {
  act(() => root?.unmount())
  root = null
  opened.length = 0
  view.closed = 0
})

const show = (element: ReactElement, cluster: string) => act(() => {
  root!.render(createElement(ClusterContext.Provider,
    { value: { currentCluster: cluster, setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
    createElement(DockContext.Provider, { value: dock }, element)))
})

function mount(element: ReactElement, cluster: string) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  show(element, cluster)
}

const click = (node: FakeNode) => act(() => { propsOf(node).onClick() })
const button = (label: string) => walk(container).find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === label)!
const at = { namespace: 'ns', pod: 'p', container: 'app' }

function Pod() {
  const term = usePodTerminals('p', 'ns')
  return createElement('div', null,
    createElement(PodTerminalPicker, { term, containerNames: ['app'], className: '', containers: [{ name: 'app', stdin: true, tty: true }], namespace: 'ns', name: 'p' }),
    // what a container card's terminal button calls
    createElement('button', { onClick: () => term.openExec('app') }, 'card'))
}

function Node({ draining = false }: { draining?: boolean }) {
  const data = { nodeDescribe: {}, cordonMut: {}, uncordonMut: {}, drainMut: {}, drainStatus: 'idle', isDrainMut: draining, nodeShellSettings: { isEnabled: true, namespace: 'shells', linuxImage: 'img' }, isLinuxNode: true }
  return createElement(NodeActions, { name: 'n', tr: (_k: string, fb: string) => fb, data: data as unknown as Parameters<typeof NodeActions>[0]['data'] })
}

describe('what opens a terminal keeps the cluster it opened on', () => {
  it.each([
    ['Exec', { mode: 'shell', ...at, command: '/bin/sh' }],
    ['card', { mode: 'shell', ...at, command: '/bin/sh' }],
    ['Attach', { mode: 'attach', ...at }],
  ])('the Pod drawer: %s', (label, spec) => {
    mount(createElement(Pod), 'a')
    click(button(label as string))
    expect(opened).toEqual([['a', spec]])
  })

  it('the Pod drawer: Debug keeps the cluster of its first button over the confirm window', () => {
    const element = () => createElement(PodDebugSection, { name: 'p', namespace: 'ns', describe: { phase: 'Running', containers: [{ name: 'app' }] } })
    mount(element(), 'a')
    click(byTestId(container, 'pod-debug-button')!)
    show(element(), 'b')
    click(byTestId(container, 'pod-debug-confirm')!)
    expect(opened).toEqual([['a', { mode: 'debug', namespace: 'ns', pod: 'p', target: 'app', image: 'img' }]])
  })

  // PodInfo is not drawn here: its container cards must hand their button the opener that takes the cluster
  it('the Pod drawer: the container cards open through openExec', () => {
    expect(podInfoSource).toContain('const { openExec } = term')
    expect(podInfoSource.match(/onExec=\{[^}]*\}/g)).toEqual(['onExec={openExec}'])
  })

  it.each([false, true])('the Node drawer: Debug takes the settings of now, keeping the drawer while a drain runs (%s)', (draining) => {
    mount(createElement(Node, { draining }), 'a')
    click(button('Debug'))
    expect(opened).toEqual([['a', { mode: 'node', node: 'n', namespace: 'shells', image: 'img' }, { keepDrawer: draining }]])
  })

  it('Cluster View: the Exec tab keeps the cluster it was opened on and closes its window', () => {
    mount(createElement(PodExecPanel), 'a')
    expect(opened).toEqual([])
    show(createElement(PodExecPanel), 'b')
    click(button('Exec'))
    expect(opened).toEqual([['a', { mode: 'shell', ...at, command: '/bin/sh' }]])
    expect(view.closed).toBe(1)
  })
})
