import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { NodeBoxRow } from '@/services/api'
import type { PodContextMenuPosition } from '../ClusterViewContext'

// Cluster View's pod menu sits where the pod card was right-clicked. A scroll of the page or of a box holding that card
// moves the card away from the menu, so it closes; a scroll elsewhere (the sidebar keeping the page's entry in view while
// the page opens, which scrolls its own box for about 200 ms) leaves it open, as the workload lists' row menu does
// (scrollMovesButton). A resize closes it, and a menu with no card named closes on any scroll, as before.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
const view = vi.hoisted(() => ({ menu: null as PodContextMenuPosition | null, set: vi.fn() }))
vi.mock('../ClusterViewContext', () => ({
  useClusterView: () => ({
    podContextMenu: view.menu, setPodContextMenu: view.set,
    deleteTargetPod: null, closeDeleteModal: () => {}, selectedPod: null, closeDetailModal: () => {},
    isNamespaceDropdownOpen: false, setIsNamespaceDropdownOpen: () => {}, namespaceDropdownRef: { current: null },
    isExecContainerDropdownOpen: false, setIsExecContainerDropdownOpen: () => {},
    isExecShellDropdownOpen: false, setIsExecShellDropdownOpen: () => {},
    execContainerDropdownRef: { current: null }, execShellDropdownRef: { current: null },
  }),
}))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => {} }))

import { useClusterEffects } from './useClusterEffects'

type Listener = (e: Event) => void
// the window's listeners as the hook adds and removes them
function page() {
  const on = new Map<string, Set<Listener>>()
  const listeners = (type: string) => on.get(type) ?? new Set<Listener>()
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: Listener) => on.set(type, listeners(type).add(fn)),
    removeEventListener: (type: string, fn: Listener) => listeners(type).delete(fn),
  })
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} })
  return {
    fire(type: string, target: unknown = null) {
      for (const fn of [...listeners(type)]) fn({ type, target } as unknown as Event)
    },
    count: (type: string) => listeners(type).size,
  }
}

const card = { name: 'the pod card' } as unknown as Element
// a box: the document, the node boxes' scroll box, the sidebar, the menu
const holding = (...inside: unknown[]) => ({ contains: (n: unknown) => inside.includes(n) })
const pod = { name: 'web-0', namespace: 'shop', node_name: 'n1' } as unknown as NodeBoxRow

function opened(anchor?: Element | null) {
  view.menu = { x: 10, y: 20, pod, ...(anchor === undefined ? {} : { anchor }) }
  view.set.mockClear()
  const p = page()
  fakeRender(() => useClusterEffects())
  return p
}

afterEach(() => {
  fakeUnmount()
  view.menu = null
  vi.unstubAllGlobals()
})

describe("Cluster View's pod menu and a scroll", () => {
  it('closes on a scroll of the page or of a box that holds the card it opened on', () => {
    for (const box of [holding(card), holding({ name: 'the node box' }, card)]) {
      const p = opened(card)
      p.fire('scroll', box)
      expect(view.set).toHaveBeenCalledWith(null)
      fakeUnmount()
    }
  })

  it('stays open on a scroll elsewhere: the sidebar keeping its entry in view, the window, nothing', () => {
    const p = opened(card)
    p.fire('scroll', holding({ name: 'a sidebar link' }))
    p.fire('scroll', {})
    p.fire('scroll', null)
    expect(view.set).not.toHaveBeenCalled()
  })

  it('closes on a resize whatever it holds', () => {
    const p = opened(card)
    p.fire('resize')
    expect(view.set).toHaveBeenCalledWith(null)
  })

  it('a menu that names no card closes on any scroll, as it did', () => {
    for (const anchor of [undefined, null]) {
      const p = opened(anchor)
      p.fire('scroll', holding({ name: 'a sidebar link' }))
      expect(view.set).toHaveBeenCalledWith(null)
      fakeUnmount()
    }
  })

  it('listens only while a menu is open and takes its listeners away when it closes', () => {
    const p = opened(card)
    expect([p.count('scroll'), p.count('resize')]).toEqual([1, 1])
    fakeUnmount()
    expect([p.count('scroll'), p.count('resize')]).toEqual([0, 0])
    view.menu = null
    const q = page()
    fakeRender(() => useClusterEffects())
    expect([q.count('scroll'), q.count('resize')]).toEqual([0, 0])
  })
})
