import { afterEach, describe, expect, it, vi } from 'vitest'

// PanelFrame wraps the body it draws in PanelBoundary: a body that throws leaves its own place a line and a button, and the
// panel's header stays. The reads and the screen hooks are stood in for; the tree runs in react-dom with a few DOM parts,
// as panels/PanelBoundary.test.ts does.

vi.hoisted(() => {
  class FakeNode {
    nodeType: number
    nodeName: string
    ownerDocument: unknown
    childNodes: FakeNode[] = []
    parentNode: FakeNode | null = null
    nodeValue: string | null = null
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    style: Record<string, string> = {}
    attributes: Record<string, string> = {}
    constructor(type: number, name: string, doc: unknown) { this.nodeType = type; this.nodeName = name; this.ownerDocument = doc }
    get tagName() { return this.nodeName }
    get localName() { return this.nodeName.toLowerCase() }
    get firstChild() { return this.childNodes[0] ?? null }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null }
    get textContent(): string { return this.nodeType === 3 ? (this.nodeValue ?? '') : this.childNodes.map((c) => c.textContent).join('') }
    set textContent(v: string) {
      this.childNodes = []
      if (v) this.appendChild(Object.assign(new FakeNode(3, '#text', this.ownerDocument), { nodeValue: v }))
    }
    appendChild(c: FakeNode) { return this.insertBefore(c, null) }
    insertBefore(c: FakeNode, ref: FakeNode | null) {
      c.parentNode?.removeChild(c)
      const at = ref ? this.childNodes.indexOf(ref) : -1
      if (at < 0) this.childNodes.push(c)
      else this.childNodes.splice(at, 0, c)
      c.parentNode = this
      return c
    }
    removeChild(c: FakeNode) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; return c }
    setAttribute(k: string, v: unknown) { this.attributes[k] = String(v) }
    removeAttribute(k: string) { delete this.attributes[k] }
    addEventListener() {}
    removeEventListener() {}
  }
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  document.createElement = (tag: string) => new FakeNode(1, tag.toUpperCase(), document)
  document.createElementNS = (_ns: string, tag: string) => new FakeNode(1, tag, document)
  document.createTextNode = (v: string) => Object.assign(new FakeNode(3, '#text', document), { nodeValue: v })
  document.container = () => new FakeNode(1, 'DIV', document)
  const window = Object.assign(new EventTarget(), {
    document,
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLIFrameElement: class {},
  })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // uPlot reads these when it is imported
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
})

const answer = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./screenHooks', () => ({
  useNearScreen: () => [{ current: null }, true],
  useWidth: () => [{ current: null }, 400],
  usePageVisible: () => true,
  useAfter: () => false,
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => ({ result: answer, loading: false, refreshing: false, unavailable: false, readAt: 1 }) }))
vi.mock('./exemplars', () => ({ exemplarRequests: () => [], useExemplars: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => null }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => null }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./PanelMenu', () => ({ default: () => null }))
vi.mock('./panels/bodies', () => ({
  PANEL_BODIES: {
    timeseries: () => { throw new RangeError('Maximum call stack size exceeded') },
  },
}))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import PanelFrame from './PanelFrame'
import type { Panel } from './model'

let root: Root | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

describe('PanelFrame', () => {
  it('leaves a line and a button in the place of a body that throws, and keeps the panel header', async () => {
    const container = (document as unknown as { container: () => { textContent: string } }).container()
    root = createRoot(container as unknown as Element, { onCaughtError: () => {} })
    const panel = { kind: 'timeseries', queries: [], options: {} } as unknown as Panel
    await act(async () => {
      root!.render(createElement(PanelFrame, { name: 'p1', panel, title: 'My panel', ctx: { cluster: 'c', fromMs: 0, toMs: 1000, step: 15, variables: {} } as never }))
    })
    expect(container.textContent).toContain('My panel')
    expect(container.textContent).toContain('dashboards.chart.drawFailed')
    expect(container.textContent).toContain('dashboards.chart.drawRetry')
  })

  it('says a step was not run when its options cannot be carried out', async () => {
    const container = (document as unknown as { container: () => { textContent: string } }).container()
    root = createRoot(container as unknown as Element, { onCaughtError: () => {} })
    const panel = { kind: 'timeseries', queries: [], options: {}, transforms: [{ id: 'prepareTimeSeries', options: { format: 'multi' } }] } as unknown as Panel
    await act(async () => {
      root!.render(createElement(PanelFrame, { name: 'p1', panel, title: 'My panel', ctx: { cluster: 'c', fromMs: 0, toMs: 1000, step: 15, variables: {} } as never }))
    })
    expect(container.textContent).toContain('dashboards.panel.transformsNotRun')
  })
})
