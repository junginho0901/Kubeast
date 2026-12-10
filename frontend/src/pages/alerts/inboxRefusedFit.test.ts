import { afterAll, describe, expect, it, vi } from 'vitest'

// The Alerts inbox's two guards together, as AlertInbox composes them: useFailedHold(fitted) gives the row count a
// refused read keeps, and serverPageRead(page, rows, fit) turns it into the read. Under Fit the first page is one block
// whatever the count; with a fixed count the refused read keeps the count it was refused with. Run in react-dom with
// the few DOM parts it touches (as in useFailedHold.test.ts).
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
import source from './AlertInbox.tsx?raw'
import { useFailedHold } from './useFailedHold'
import { serverPageRead, FIT_FIRST_BLOCK } from '@/utils/fitServerPage'

const container = {
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: document, addEventListener() {}, removeEventListener() {}, childNodes: [], firstChild: null,
} as unknown as HTMLElement

afterAll(() => {
  vi.unstubAllGlobals()
})

const refusal = () => Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } })

function inbox(fit: boolean, page: number) {
  const asked: { limit: number; offset: number }[] = []
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Screen({ fitted }: { fitted: number }) {
    const { perPage, settle } = useFailedHold(fitted)
    const read = serverPageRead(page, perPage, fit)
    const { error, isFetching } = useQuery({
      queryKey: ['alert-inbox', 'list', 'self', read],
      queryFn: async () => {
        asked.push(read)
        throw refusal()
      },
    })
    settle(!!error, isFetching)
    return null
  }
  const root = createRoot(container)
  const show = async (fitted: number) => {
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(Screen, { fitted })))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }
  return { asked, show, stop: () => act(async () => root.unmount()) }
}

describe('the Alerts inbox read while refused, hold and page read together', () => {
  it('under Fit asks the first-page block once while the count wavers', async () => {
    const screen = inbox(true, 1)
    for (const rows of [7, 8, 7, 8, 7]) await screen.show(rows)
    expect(screen.asked).toEqual([{ offset: 0, limit: FIT_FIRST_BLOCK }])
    await screen.stop()
  })

  it('under Fit asks a later page once, from the rows it was refused with', async () => {
    const screen = inbox(true, 2)
    for (const rows of [7, 8, 7, 8, 7]) await screen.show(rows)
    expect(screen.asked).toEqual([{ offset: 7, limit: 7 }])
    await screen.stop()
  })

  it('with a fixed count keeps the count the read was refused with', async () => {
    const screen = inbox(false, 1)
    for (const rows of [7, 8, 7, 8, 7]) await screen.show(rows)
    expect(screen.asked).toEqual([{ offset: 0, limit: 7 }])
    await screen.stop()
  })

  it('is the pair AlertInbox calls', () => {
    expect(source).toContain('const { perPage: rowsPerPage, settle } = useFailedHold(fitted)')
    expect(source).toContain('settle(!!error, isFetching)')
    expect(source).toContain('...serverPageRead(page, rowsPerPage, fit)')
  })
})
