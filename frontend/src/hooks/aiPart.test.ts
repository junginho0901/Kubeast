import { mount } from '@/testing/renderTest'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { AsPartContext } from './aiPart'
import { useAIContext } from './useAIContext'

function Told({ part }: { part?: boolean }) {
  useAIContext({ source: 'ResourceDetailDrawer', summary: 'web', part }, [])
  return null
}

describe('a layer told from inside a Dock window', () => {
  it.each([[false, undefined], [true, true]])('inside %s is registered as a part %s', async (inside, part) => {
    const registerLayer = vi.fn()
    const page = { registerLayer, unregisterLayer: () => {} } as unknown as PageContextValue
    const view = await mount(createElement(PageContextCtx.Provider, { value: page },
      createElement(AsPartContext.Provider, { value: inside }, createElement(Told, {}))))
    expect(registerLayer).toHaveBeenCalledTimes(1)
    expect(registerLayer.mock.calls[0][2] || undefined).toBe(part)
    await view.unmount()
  })

  it('registers a window opened from inside one as a window', async () => {
    const registerLayer = vi.fn()
    const page = { registerLayer, unregisterLayer: () => {} } as unknown as PageContextValue
    const view = await mount(createElement(PageContextCtx.Provider, { value: page },
      createElement(AsPartContext.Provider, { value: true }, createElement(Told, { part: false }))))
    expect(registerLayer.mock.calls[0][2]).toBe(false)
    await view.unmount()
  })
})
