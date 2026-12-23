import { afterEach, describe, expect, it, vi } from 'vitest'

// usePanelResult mounted in react-dom: a panel with no answer whose read is cancelled says so (the hook's `stopped`
// from the query's pending-and-idle state) instead of reading for ever, and a panel that is not asked (off the screen,
// a hidden tab) is waiting, not cancelled. A few DOM parts stand in for the browser, as ScreenBoundary.test.ts does.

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
  const window = Object.assign(new EventTarget(), { document, location: { search: '' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('matchMedia', () => ({ addEventListener() {}, removeEventListener() {} }))
})

// a read that never answers and stops with its request
vi.mock('./queries', async (original) => ({
  ...(await original<typeof import('./queries')>()),
  runRequest: (_r: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))) }),
}))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { usePanelResult, type PanelRead } from './usePanelResult'
import { panelState } from './panelState'
import type { PanelRequest } from './queries'

const requests = [{ kind: 'prometheus', refId: 'A', cluster: 'c', expr: 'up', instant: false, start: 1, end: 2, step: 15, interval: '15s' }] as PanelRequest[]
let root: Root | null = null
let seen: PanelRead | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  seen = null
})

async function mount(enabled: boolean) {
  function Probe() {
    seen = usePanelResult(requests, enabled, 'v')
    return null
  }
  const container = (document as unknown as { container: () => unknown }).container()
  root = createRoot(container as Element)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
  })
}

describe('usePanelResult after a cancel', () => {
  it('reads until it is cancelled, then says it was cancelled and is no longer reading', async () => {
    await mount(true)
    expect(seen).toMatchObject({ loading: true })
    expect(seen?.cancelled).toBeUndefined()
    await act(async () => {
      seen!.cancel!()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(seen).toMatchObject({ cancelled: true, loading: false, refreshing: false, result: null })
    expect(panelState(seen!)).toBe('cancelled')
    expect(seen?.retry).toBeTypeOf('function')
  })

  it('does not call a panel that was never asked cancelled', async () => {
    await mount(false)
    expect(seen?.cancelled).toBeUndefined()
    expect(panelState(seen!)).toBe('loading')
  })
})
