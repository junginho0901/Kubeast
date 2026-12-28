import { mount } from '@/testing/renderTest'
import { Component, createElement, Suspense, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { onPreloadError } from '@/utils/quietImport'
import { dashboardsModule } from './contract'

// The starred list and the dashboards of the Go to window say in their place that their file could not be read: neither
// reloads the page, which would take what is typed on it.

vi.mock('./goTo', () => { throw new Error('the chunk is gone') })
vi.mock('./nav/StarredNav', () => { throw new Error('the chunk is gone') })

const reload = vi.fn()
const reloads = async (error: unknown) => {
  expect(error).toBeInstanceOf(Error)
  onPreloadError(error, reload)
  await new Promise((r) => setTimeout(r, 5))
  return reload.mock.calls.length
}
beforeEach(() => {
  reload.mockClear()
  Object.assign(window, { sessionStorage: { getItem: () => null, setItem: () => {} } })
  Object.assign(document, { querySelector: () => null })
})

let caught: unknown = null
class Holds extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    caught = error
  }
  render() {
    return this.state.failed ? null : createElement(Suspense, { fallback: null }, this.props.children)
  }
}

describe('a part whose file cannot be read', () => {
  it('does not reload the page: the dashboards of the Go to window', async () => {
    const error = await Promise.resolve(dashboardsModule.goTo!.load()).then(() => null, (e: unknown) => e)
    expect(await reloads(error)).toBe(0)
  })

  it('does not reload the page: the starred list', async () => {
    const below = dashboardsModule.menus.flatMap((g) => g.items).flatMap((i) => (i.below ? [i.below] : []))
    expect(below).toHaveLength(1)
    const m = await mount(createElement(Holds, null, createElement(below[0], { open: true })) as never)
    for (let i = 0; i < 5; i++) await m.settle()
    expect(await reloads(caught)).toBe(0)
    await m.unmount()
  })

  it('reloads it for any other', async () => {
    expect(await reloads(new Error('another chunk'))).toBe(1)
  })
})
