import { afterEach, describe, expect, it, vi } from 'vitest'

// ScreenBoundary (Layout's route outlet, detail drawer and floating chat, and a Dock window) keeps an error a child
// throws while drawing to its own place: the catalog's line and the error's message there, Retry (and Close for all but
// the screen), the sibling beside it drawn as before; the same address keeps the line, another one draws the child again, and with no
// error the child is drawn alone. The tree runs in react-dom with a few DOM parts, as ModelUses.test.ts does.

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
})

const catalogs = vi.hoisted(() => ({ en: {} as unknown, ko: {} as unknown }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // the English catalog's words, which must be there in both catalogs and be the call's default
    t: (key: string, o: { defaultValue?: string }) => {
      const find = (catalog: unknown) => key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], catalog)
      const [en, ko] = [find(catalogs.en), find(catalogs.ko)]
      if (typeof en !== 'string' || typeof ko !== 'string') throw new Error(`no ${key} in the en and ko catalogs`)
      if (en !== o.defaultValue) throw new Error(`${key} reads "${en}" in the catalog and "${o.defaultValue}" by default`)
      return en
    },
  }),
}))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { propsOf, walk, type FakeNode as Drawn } from '@/testing/fakeDom'
import { ResourceDetailContext } from './ResourceDetailContext'
import ScreenBoundary from './ScreenBoundary'

catalogs.en = en
catalogs.ko = ko

type Place = 'screen' | 'drawer' | 'chat' | 'dock'
let root: Root | null = null
let container: { textContent: string } | null = null
const caught: unknown[] = []

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container = null
  caught.length = 0
})

function Screen({ throws }: { throws: boolean }) {
  if (throws) throw new TypeError("Cannot read properties of undefined (reading 'map')")
  return createElement('p', null, 'the screen')
}

// Layout's shape: the sidebar beside the boundary that holds the screen
async function draw(at: string, throws: boolean, place: Place = 'screen') {
  if (!root) {
    container = (document as unknown as { container: () => { textContent: string } }).container()
    root = createRoot(container as unknown as Element, { onCaughtError: (error) => { caught.push(error) } })
  }
  await act(async () => {
    root!.render(createElement('div', null,
      createElement('nav', null, 'the sidebar'),
      createElement(ScreenBoundary, { at, place, children: createElement(Screen, { throws }) })))
  })
  return container!.textContent
}

describe('ScreenBoundary', () => {
  it('draws the child alone while it draws', async () => {
    expect(await draw('/workloads/pods', false)).toBe('the sidebarthe screen')
    expect(caught).toEqual([])
  })

  it('shows the line and the error in the place of a child that throws, and the sibling stays', async () => {
    const text = await draw('/workloads/pods', true)
    expect(text.startsWith('the sidebar')).toBe(true)
    expect(text).toContain(en.layout.screenFailed)
    expect(text).toContain("Cannot read properties of undefined (reading 'map')")
    expect(text).toContain(en.common.retry)
    expect(text).not.toContain('the screen')
    expect(text).not.toContain(en.common.close)
    expect(caught).toHaveLength(1)
  })

  it("the drawer's place says its own line and offers Close too", async () => {
    const text = await draw('/workloads/pods?detail=Pod/shop/web-1', true, 'drawer')
    expect(text).toContain(en.layout.detailsFailed)
    expect(text).toContain(en.common.retry)
    expect(text).toContain(en.common.close)
    expect(text.startsWith('the sidebar')).toBe(true)
  })

  it("the floating chat's place says its own line, offers Close and leaves the screen beside it", async () => {
    const text = await draw('/workloads/pods', true, 'chat')
    expect(text).toContain(en.floatingChat.failed)
    expect(text).toContain("Cannot read properties of undefined (reading 'map')")
    expect(text).toContain(en.common.retry)
    expect(text).toContain(en.common.close)
    expect(text.startsWith('the sidebar')).toBe(true)
    expect(caught).toHaveLength(1)
  })

  it("a Dock window's place says its own line, Retry draws it again and Close closes that window alone", async () => {
    const closeWindow = vi.fn()
    const closeDrawer = vi.fn()
    container = (document as unknown as { container: () => { textContent: string } }).container()
    root = createRoot(container as unknown as Element, { onCaughtError: (error) => { caught.push(error) } })
    const drawWindow = (throws: boolean) => act(async () => {
      root!.render(createElement(ResourceDetailContext.Provider,
        { value: { target: null, open: () => {}, close: closeDrawer, goBack: () => {}, canGoBack: false } },
        createElement(ScreenBoundary, { at: '1', place: 'dock', onClose: closeWindow, children: createElement(Screen, { throws }) })))
    })
    const press = (label: string) => act(async () => {
      propsOf(walk(container as unknown as Drawn).find((n) => n.nodeName === 'BUTTON' && n.textContent === label)!).onClick()
    })
    await drawWindow(true)
    expect(container.textContent).toContain(en.layout.dockFailed)
    // the second time its file cannot be read the page is not reloaded for it (utils/quietImport), so the card says what to do
    expect(en.layout.dockFailed).toContain('Reload the page.')
    expect(container.textContent).toContain("Cannot read properties of undefined (reading 'map')")
    await press(en.common.close)
    expect(closeWindow).toHaveBeenCalledTimes(1)
    expect(closeDrawer).not.toHaveBeenCalled()
    await drawWindow(false)
    await press(en.common.retry)
    expect(container.textContent).toBe('the screen')
  })

  it('says that it threw through onFail, and with noRetry offers Close alone', async () => {
    const failed = vi.fn()
    container = (document as unknown as { container: () => { textContent: string } }).container()
    root = createRoot(container as unknown as Element, { onCaughtError: (error) => { caught.push(error) } })
    await act(async () => {
      root!.render(createElement(ResourceDetailContext.Provider,
        { value: { target: null, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
        createElement(ScreenBoundary, { at: '1', place: 'dock', noRetry: true, onFail: failed, onClose: () => {}, children: createElement(Screen, { throws: true }) })))
    })
    expect(failed).toHaveBeenCalledTimes(1)
    const buttons = walk(container as unknown as Drawn).filter((n) => n.nodeName === 'BUTTON').map((n) => n.textContent)
    expect(buttons).toEqual([en.common.close])
  })

  it('keeps the line at the same address and draws the child again at another', async () => {
    await draw('/workloads/pods', true)
    expect(await draw('/workloads/pods', false)).toContain(en.layout.screenFailed)
    expect(await draw('/workloads/deployments', false)).toBe('the sidebarthe screen')
  })
})
