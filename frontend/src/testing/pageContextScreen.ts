import { createElement, useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from '@/testing/renderTest'
import { useAIContext, type AIContextInput } from '@/hooks/useAIContext'
import { usePageContext, type PageContextSnapshot } from '@/components/PageContext'
import { PageContextProvider } from '@/components/PageContextProvider'

// The screen the page-context tests draw: the real provider and the real hook (renderTest.ts) around the layers a test names,
// and the snapshot the chat would send read from it. A test file that imports this mocks react-i18next itself.

export const failure = (status: number, reason: string) => Object.assign(new Error(reason), { response: { status, data: { detail: reason } } })
export const inbox: AIContextInput = { summary: 'alerts: 3 (firing 1, stale 0, resolved 2)', data: { cluster: 'c1' } }
export const explore: AIContextInput = { source: 'base', summary: 'Explore · TraceQL on c1', data: { screen: 'explore' } }

function Layer({ input }: { input: AIContextInput | null }) {
  useAIContext(input, [input?.summary, JSON.stringify(input?.data ?? null)])
  return null
}
const taken: { snapshot: () => PageContextSnapshot } = { snapshot: () => { throw new Error('not mounted') } }
function Probe() {
  const ctx = usePageContext()
  useEffect(() => { taken.snapshot = ctx.getSnapshot }, [ctx])
  return null
}

let mounted: Mounted | null = null
export const unmountScreen = async () => { await mounted?.unmount(); mounted = null }

export const screen = async (path: string, layers: (AIContextInput | null)[]) => {
  mounted = await mount(createElement(MemoryRouter, { initialEntries: [path] }, createElement(PageContextProvider, null, createElement(Probe), ...layers.map((l, i) => createElement(Layer, { key: i, input: l })))))
  await mounted.settle()
  return taken.snapshot()
}
