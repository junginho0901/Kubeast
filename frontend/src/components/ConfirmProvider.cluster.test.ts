import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

// A confirm window asks about an object of the cluster it opened on; the write after it carries the cluster selected
// when it goes out. Runs the real provider in react-dom with nothing it renders being an element.
vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

// the window's frame: notes whether it is open and keeps its buttons to press
const shown = vi.hoisted(() => ({ open: false, footer: null as unknown }))
vi.mock('@/components/ui/Dialog', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    Dialog: ({ footer }: { footer: unknown }) => {
      useLayoutEffect(() => {
        shown.open = true
        shown.footer = footer
        return () => { shown.open = false }
      })
      return null
    },
  }
})
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ClusterContext } from '@/contexts/ClusterContext'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { useConfirm, useShownSignal, type ConfirmFn } from '@/services/confirm'
import ConfirmProvider from './ConfirmProvider'

let root: Root
let confirm: ConfirmFn

let shownSignal: () => AbortSignal | undefined

function Screen({ object }: { object: string }) {
  confirm = useConfirm()
  shownSignal = useShownSignal(object)
  return null
}

const show = (cluster: string, object = 'pod-1') => act(() => {
  setCurrentClusterRef(cluster)
  root.render(createElement(ClusterContext.Provider,
    { value: { currentCluster: cluster, setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
    createElement(ConfirmProvider, null, createElement(Screen, { object }))))
})

function start(cluster: string) {
  const container = { nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', addEventListener() {}, removeEventListener() {}, ownerDocument: document, textContent: '' }
  root = createRoot(container as unknown as HTMLElement)
  show(cluster)
}

function ask() {
  const answers: boolean[] = []
  act(() => { void confirm({ title: 'Managed by Argo CD' }).then((ok) => answers.push(ok)) })
  return answers
}

const press = (which: 0 | 1) => act(async () => {
  const buttons = (shown.footer as ReactElement<{ children: ReactElement<{ onClick: () => void }>[] }>).props.children
  buttons[which].props.onClick()
})

afterEach(() => {
  act(() => root.unmount())
  setCurrentClusterRef('')
})

describe('a confirm window and the cluster', () => {
  it('closes as Cancel does when another cluster is selected', async () => {
    start('a')
    const answers = ask()
    expect(shown.open).toBe(true)
    show('b')
    await act(async () => {})
    expect(shown.open).toBe(false)
    expect(answers).toEqual([false])
  })

  it('stays open while the cluster is the same, and answers its button', async () => {
    start('a')
    const answers = ask()
    show('a')
    await act(async () => {})
    expect(shown.open).toBe(true)
    expect(answers).toEqual([])
    await press(1)
    expect(answers).toEqual([true])
  })

  it('answers no to a question a second one replaces', async () => {
    start('a')
    const first = ask()
    const second = ask()
    await act(async () => {})
    expect(first).toEqual([false])
    expect(second).toEqual([])
    await press(1)
    expect(second).toEqual([true])
  })

  it('opens again on the cluster selected after', async () => {
    start('a')
    show('b')
    const answers = ask()
    expect(shown.open).toBe(true)
    await press(0)
    expect(answers).toEqual([false])
  })

  it('closes as Cancel does when the object it asked about is no longer shown', async () => {
    start('a')
    const answers: boolean[] = []
    act(() => { void confirm({ title: 'Managed by Argo CD', signal: shownSignal() }).then((ok) => answers.push(ok)) })
    show('a')
    await act(async () => {})
    expect(shown.open).toBe(true)
    show('a', '')
    await act(async () => {})
    expect(shown.open).toBe(false)
    expect(answers).toEqual([false])
  })

  it('sits under the cluster in the app: above it every window would close as it opens', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
    const at = app.indexOf('<ClusterProvider>')
    expect(at).toBeGreaterThan(-1)
    expect(app.indexOf('<ConfirmProvider>')).toBeGreaterThan(at)
  })
})
