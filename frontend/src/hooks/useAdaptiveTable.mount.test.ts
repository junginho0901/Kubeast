import { afterAll, describe, expect, it, vi } from 'vitest'
import { mount } from '@/testing/renderTest'
import { act, createElement, useState } from 'react'
import { useAdaptiveTable } from './useAdaptiveTable'

// A page counts its rows from one read and draws the table when another answers (Monitoring: the node list, then the
// metrics). The table is fitted and measured when it comes on screen, though the count it was given did not change.

const watched: { attributes: Record<string, string> }[] = []
vi.stubGlobal('ResizeObserver', class {
  observe(el: { attributes: Record<string, string> }) { watched.push(el) }
  disconnect() {}
})
afterAll(() => vi.unstubAllGlobals())

let show: (on: boolean) => void = () => {}
function Page() {
  const [on, setOn] = useState(false)
  show = setOn
  const { containerRef, bodyRef } = useAdaptiveTable({ recalculationKey: 7 })
  return on ? createElement('div', { ref: containerRef }, createElement('div', { ref: bodyRef, 'data-testid': 'wrapper' })) : createElement('p', null, 'Loading')
}

const seen = () => watched.filter((el) => el.attributes['data-testid'] === 'wrapper').length

describe('useAdaptiveTable', () => {
  it('follows a table that mounts after its rows were counted, and the next one after a spinner', async () => {
    await mount(createElement(Page))
    expect(seen()).toBe(0)
    await act(async () => show(true))
    const first = seen()
    expect(first, 'the fit and the row count each watch the wrapper').toBeGreaterThanOrEqual(2)
    await act(async () => show(false))
    await act(async () => show(true))
    expect(seen()).toBeGreaterThanOrEqual(first + 2)
  })
})
