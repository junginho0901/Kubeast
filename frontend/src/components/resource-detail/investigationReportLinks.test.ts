import { afterAll, describe, expect, it, vi } from 'vitest'
await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { byTestId, propsOf, walk, type FakeNode } from '@/testing/fakeDom'
import { useModalStackEntry } from '@/hooks/useModalStack'
import type { Investigation } from '@/services/api/investigations'
import { AIMarkdown } from '@/components/AIMarkdown'
import { ResourceDetailContext, type ResourceDetailTarget } from '@/components/ResourceDetailContext'
import { drawerKeydown } from '@/components/resource-detail/drawerDialog'

// The object links of an investigation report open the object's window over the report, on the report's cluster only.

const state = vi.hoisted(() => ({ selected: 'a' }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { cluster?: string }) => `${key}:${o?.cluster ?? ''}` }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: state.selected }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('react-dom', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-dom')>()), createPortal: (children: ReactNode) => children }))

import InvestigationReportModal from '@/components/InvestigationReportModal'

const keys: ((e: unknown) => void)[] = []
Object.assign(document, {
  addEventListener: (type: string, run: (e: unknown) => void) => { if (type === 'keydown') keys.push(run) },
  removeEventListener: (type: string, run: (e: unknown) => void) => { if (type === 'keydown' && keys.includes(run)) keys.splice(keys.indexOf(run), 1) },
})
Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [], querySelector: () => null, contains: () => true, focus: () => {} })
afterAll(() => vi.unstubAllGlobals())

const escape = () => act(async () => {
  let stopped = false
  for (const run of [...keys]) if (!stopped) run({ key: 'Escape', stopPropagation: () => { stopped = true }, preventDefault: () => {} })
})

const LINK = '[api-0](kubest://pod?ns=web&name=api-0)'
const report = { id: 'inv-1', alertname: 'A', cluster: 'a', namespace: 'web', severity: 'warning', status: 'completed', received_at: '2026-11-23T02:00:00Z',
  model: '', iterations: 1, duration_ms: 1, repeat_count: 0, error: '', report: LINK, result: null, labels: {}, annotations: {}, generator_url: '', alertmanager_url: '', tool_calls: [] } as unknown as Investigation

// stands in for the resource drawer, with the drawer's own place in the window stack and its keys
let drawerZ = 0
function Drawer({ target, close }: { target: ResourceDetailTarget; close: () => void }) {
  const { isTop, zIndex } = useModalStackEntry(true)
  drawerZ = zIndex
  useState(() => document.addEventListener('keydown', drawerKeydown(() => null, isTop, close, document) as never))
  return createElement('div', { 'data-testid': 'drawer' }, target.name)
}

const opened: ResourceDetailTarget[] = []
function Screen({ onClose }: { onClose: () => void }) {
  const [target, setTarget] = useState<ResourceDetailTarget | null>(null)
  const close = () => setTarget(null)
  const value = { target, open: (t: ResourceDetailTarget) => { opened.push(t); setTarget(t) }, close, goBack: close, canGoBack: false }
  return createElement(ResourceDetailContext.Provider, { value },
    createElement(InvestigationReportModal, { id: 'inv-1', load: async () => report, onClose }),
    target ? createElement(Drawer, { target, close }) : null)
}

const mount = async (onClose: () => void) => {
  const container = document.createElement('div') as unknown as FakeNode
  const root = createRoot(container as never)
  const queries = new QueryClient()
  queries.setQueryData(['investigations', 'one', 'inv-1'], report)
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queries }, createElement(Screen, { onClose }))) })
  return { container, unmount: () => act(async () => root.unmount()) }
}
const link = (container: FakeNode) => walk(container).find((n) => n.nodeName === 'A' && String(propsOf(n).href).startsWith('kubest://'))

describe('an object link in an investigation report', () => {
  it('opens the object over the report, and Escape closes the object first', async () => {
    state.selected = 'a'
    const onClose = vi.fn()
    const screen = await mount(onClose)
    await act(async () => { propsOf(link(screen.container)!).onClick({ preventDefault: () => {} }) })
    expect(opened.at(-1)).toEqual({ kind: 'Pod', name: 'api-0', namespace: 'web' })
    expect(byTestId(screen.container, 'drawer')).toBeDefined()
    const modalZ = walk(screen.container).map((n) => (propsOf(n)?.style as { zIndex?: number } | undefined)?.zIndex).find((z) => z !== undefined)!
    expect(drawerZ).toBeGreaterThan(modalZ)
    await escape()
    expect(byTestId(screen.container, 'drawer')).toBeUndefined()
    expect(onClose).not.toHaveBeenCalled()
    await escape()
    expect(onClose).toHaveBeenCalledOnce()
    await screen.unmount()
  })

  it('is text on a report of another cluster', async () => {
    state.selected = 'b'
    const screen = await mount(() => {})
    expect(link(screen.container)).toBeUndefined()
    expect(byTestId(screen.container, 'link-other-cluster')).toBeDefined()
    await screen.unmount()
  })
})

describe('AIMarkdown with object links', () => {
  const draw = (text: string, objectLinks?: boolean) => renderToStaticMarkup(createElement(AIMarkdown, { objectLinks }, text))

  it('keeps a kubest link only when asked', () => {
    expect(draw(LINK, true)).toContain('href="kubest://pod?ns=web&amp;name=api-0"')
    expect(draw(LINK)).toContain('href=""')
  })

  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'KUBEST://pod?ns=web&name=api-0'])('still empties %s', (address) => {
    const html = draw(`[x](${address})`, true)
    expect(html).toContain('href=""')
  })

  it('does not load an image from a kubest address', () => {
    expect(draw('![x](kubest://pod?ns=web&name=api-0)', true)).not.toContain('<img')
  })
})
