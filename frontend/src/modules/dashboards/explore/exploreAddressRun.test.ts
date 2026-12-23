import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// An Explore page that is already drawn is sent to another address (a span's "Logs for this span" is a link to the same
// route): the page runs the address's query. These tests run the real hook in react-dom, with the few DOM parts it
// touches while nothing it renders is an element, as contexts/ClusterProvider.test.ts does, and the Time range choices
// of an address holding milliseconds.

vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, location: { search: '' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useNavigate, useSearchParams } from 'react-router-dom'

import { useAddressRun, type RunOf } from './exploreAddress'

const container = {
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: document, addEventListener() {}, removeEventListener() {}, childNodes: [], firstChild: null,
} as unknown as HTMLElement

const DEFAULTS = { from: 'now-1h', to: 'now' }
const storeOf = (v: string | null) => (v === 'loki' || v === 'victorialogs' || v === 'tempo' ? v : 'prometheus')
const at = (expr: string, extra = '') => `/explore?cluster=kind-a&store=loki&expr=${encodeURIComponent(expr)}&from=1796795549254&to=1796795553290${extra}`

let root: Root | undefined
let go: (to: string) => void = () => {}
let shown: RunOf | null = null
const started: RunOf[] = []
let clusterNow = 'kind-a'
let readyNow = true

// the page as ExplorePage holds it: the run on screen, which the hook's start changes
function Page({ first }: { first: RunOf | null }) {
  const [params] = useSearchParams()
  const [ran, setRan] = useState<RunOf | null>(first)
  shown = ran
  go = useNavigate()
  useAddressRun({ params, defaults: DEFAULTS, storeOf, ready: readyNow, cluster: clusterNow, ran, start: (asked) => { started.push(asked); setRan(asked) } })
  return null
}

const mount = async (address: string, first: RunOf | null) => {
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(MemoryRouter, { initialEntries: [address] }, createElement(Page, { first })))
  })
}
const navigate = (to: string) => act(async () => go(to))

const A: RunOf = { store: 'loki', expr: '{app="cart"}', from: '1796795549254', to: '1796795553290', namespace: '' }

beforeEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  started.length = 0
  clusterNow = 'kind-a'
  readyNow = true
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('a page already on its query, sent to another address', () => {
  it('opens on its own address without running it again', async () => {
    await mount(at(A.expr), A)
    expect(started).toEqual([])
  })

  it('runs the query the new address holds, with its store and range', async () => {
    await mount(at(A.expr), A)
    await navigate(`/explore?cluster=kind-a&store=victorialogs&expr=${encodeURIComponent('{k8s.pod.name="p"} error')}&from=1&to=2`)
    expect(started).toEqual([{ store: 'victorialogs', expr: '{k8s.pod.name="p"} error', from: '1', to: '2', namespace: '' }])
    expect(shown?.expr).toBe('{k8s.pod.name="p"} error')
  })

  it('does not run again for the address a run of the page wrote, or for a kind or cluster change alone', async () => {
    await mount(at(A.expr), A)
    await navigate(at(A.expr, '&kind=table'))
    await navigate(`${at(A.expr)}&other=1`)
    expect(started).toEqual([])
  })

  it('waits for the cluster the address names and for the store kinds, then runs', async () => {
    await mount(at(A.expr), A)
    clusterNow = 'kind-a'
    await navigate(at('{app="web"}').replace('cluster=kind-a', 'cluster=kind-b'))
    expect(started).toEqual([])
    clusterNow = 'kind-b'
    await navigate(at('{app="web"}').replace('cluster=kind-a', 'cluster=kind-b') + '&x=1')
    expect(started.map((s) => s.expr)).toEqual(['{app="web"}'])

    started.length = 0
    readyNow = false
    await navigate(at('{app="third"}').replace('cluster=kind-a', 'cluster=kind-b'))
    expect(started).toEqual([])
  })

  it('starts nothing for an address with no query', async () => {
    await mount(at(A.expr), A)
    await navigate('/explore?cluster=kind-a&store=tempo')
    expect(started).toEqual([])
  })
})
