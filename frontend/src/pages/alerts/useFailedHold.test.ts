import { afterAll, describe, expect, it, vi } from 'vitest'

// The Alerts inbox's read, as AlertInbox makes it: its key holds the read serverPageRead makes of the row count (under
// Fit the first page is one block), which the page's height gives. A refused read
// is not asked again when that count moves between 7 and 8 (the refusal notice changes the height); once the read is
// not refused the count is the page's again. Run in react-dom with the few DOM parts it touches (nothing it renders is
// an element, as in useSignInOnSessionEnd.test.ts).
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
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useFailedHold } from './useFailedHold'

const container = {
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: document, addEventListener() {}, removeEventListener() {}, childNodes: [], firstChild: null,
} as unknown as HTMLElement

afterAll(() => {
  vi.unstubAllGlobals()
})

const refusal = (status = 403) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } })

function inbox(answer: { refuse: boolean; status?: number; lateMs?: number }) {
  const asked: number[] = []
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let shown = 0
  function Screen({ fitted }: { fitted: number }) {
    const { perPage, settle } = useFailedHold(fitted)
    const { error, isFetching } = useQuery({
      queryKey: ['alert-inbox', 'list', 'self', { limit: perPage, offset: 0 }],
      queryFn: async () => {
        asked.push(perPage)
        if (answer.lateMs) await new Promise((r) => setTimeout(r, answer.lateMs))
        if (answer.refuse) throw refusal(answer.status)
        return { items: [] }
      },
    })
    settle(!!error, isFetching)
    shown = perPage
    return null
  }
  const root = createRoot(container)
  const show = async (fitted: number) => {
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(Screen, { fitted })))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }
  return { asked, show, shown: () => shown, client, stop: () => act(async () => root.unmount()) }
}

describe('the Alerts inbox read while it fails', () => {
  it('is not asked again when the row count moves 7, 8, 7 after a 500', async () => {
    const page = inbox({ refuse: true, status: 500 })
    for (const rows of [7, 8, 7, 8, 7]) await page.show(rows)
    expect(page.asked).toEqual([7])
    expect(page.shown()).toBe(7)
    await page.stop()
  })


  it('is not asked again when the row count moves 7, 8, 7', async () => {
    const answer = { refuse: true }
    const page = inbox(answer)
    for (const rows of [7, 8, 7, 8, 7]) await page.show(rows)
    expect(page.asked).toEqual([7])
    expect(page.shown()).toBe(7)
    await page.stop()
  })

  it('reads again with the page\'s row count once the refusal is lifted', async () => {
    const answer = { refuse: true }
    const page = inbox(answer)
    await page.show(7)
    await page.show(8)
    expect(page.asked).toEqual([7])
    answer.refuse = false
    await act(async () => { await page.client.refetchQueries({ type: 'active' }) })
    await page.show(8)
    expect(page.asked).toEqual([7, 7, 8])
    expect(page.shown()).toBe(8)
    await page.stop()
  })

  it('keeps its row count when the refused read is asked again and refused again', async () => {
    const answer: { refuse: boolean; lateMs?: number } = { refuse: true }
    const page = inbox(answer)
    await page.show(7)
    await page.show(8)
    answer.lateMs = 30
    const again = act(async () => { await page.client.refetchQueries({ type: 'active' }) })
    await page.show(8)
    await again
    await page.show(8)
    expect(page.asked).toEqual([7, 7])
    expect(page.shown()).toBe(7)
    await page.stop()
  })
})
