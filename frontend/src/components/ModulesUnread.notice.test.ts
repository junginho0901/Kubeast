import { createElement, useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type Mounted } from '@/testing/renderTest'
import { useAIContext } from '@/hooks/useAIContext'
import { usePageContext, type PageContextSnapshot } from './PageContext'
import { PageContextProvider } from './PageContextProvider'
import { ModulesUnread } from './ModulesUnread'

// The unread-features line is a notice to the floating chat: the drawer stays the window on top.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key, i18n: { language: 'en' } }) }))

const taken: { snapshot?: () => PageContextSnapshot } = {}
function Probe() {
  const ctx = usePageContext()
  useEffect(() => { taken.snapshot = ctx.getSnapshot }, [ctx])
  return null
}
function Drawer() {
  useAIContext({ source: 'ResourceDetailDrawer', summary: 'pod web' }, [])
  return null
}

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('ModulesUnread among the windows', () => {
  it('goes before the drawer as a notice', async () => {
    mounted = await mount(createElement(MemoryRouter, null, createElement(PageContextProvider, null,
      createElement(Probe), createElement(Drawer), createElement(ModulesUnread, { error: new Error('down') }))))
    await mounted.settle()
    expect(taken.snapshot!().overlays.map((l) => [l.source, l.kind])).toEqual([['ModulesUnread', 'notice'], ['ResourceDetailDrawer', 'window']])
  })
})
