import { afterAll, describe, expect, it, vi } from 'vitest'

// The text boxes of the Transformations section write to the form 300 ms after the typing stops; a box that loses focus
// (the press of Apply) writes at once. Run in react-dom with the few DOM parts it touches, as useSignInOnSessionEnd.test.ts does.
vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, location: { search: '' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { useSettledText } from './useSettledText'

const container = {
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: document, addEventListener() {}, removeEventListener() {}, childNodes: [], firstChild: null,
} as unknown as HTMLElement

afterAll(() => {
  vi.unstubAllGlobals()
})

type Box = ReturnType<typeof useSettledText>

async function typed(value: string, ms: number): Promise<{ box: () => Box; commits: string[]; stop: () => Promise<void> }> {
  const commits: string[] = []
  let box!: Box
  function Probe() {
    box = useSettledText(value, (text) => commits.push(text), ms)
    return null
  }
  const root = createRoot(container)
  await act(async () => { root.render(createElement(Probe)) })
  return { box: () => box, commits, stop: async () => { await act(async () => { root.unmount() }) } }
}

describe('a typed text and Apply', () => {
  it('is not written while the typing goes on, and flush writes it at once', async () => {
    const t = await typed('a', 10_000)
    await act(async () => { t.box().setText('ab') })
    expect(t.box().text).toBe('ab')
    expect(t.commits).toEqual([])
    await act(async () => { t.box().flush() })
    expect(t.commits).toEqual(['ab'])
    await t.stop()
  })

  it('writes by itself once the typing has stopped, once', async () => {
    const t = await typed('a', 20)
    await act(async () => { t.box().setText('abc') })
    await act(async () => { await new Promise((r) => setTimeout(r, 80)) })
    expect(t.commits).toEqual(['abc'])
    await t.stop()
  })

  it('flush with nothing typed writes nothing', async () => {
    const t = await typed('a', 10_000)
    await act(async () => { t.box().flush() })
    expect(t.commits).toEqual([])
    await t.stop()
  })
})
