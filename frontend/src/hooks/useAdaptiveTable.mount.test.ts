import { afterAll, describe, expect, it, vi } from 'vitest'
import { mount, type FakeNode } from '@/testing/renderTest'
import { act, createElement, useState } from 'react'
import { useAdaptiveTable } from './useAdaptiveTable'
import { Th } from '@/components/ui/Table'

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

describe('a header cell with a width', () => {
  it('keeps it after the hook has cleared style.width to fit the table', async () => {
    let cell: FakeNode | undefined
    let cleared = false
    function Fitted() {
      const { containerRef, bodyRef } = useAdaptiveTable({ recalculationKey: 1 })
      const measured = (el: HTMLDivElement | null) => {
        if (el && !cell) {
          const th = (el as unknown as FakeNode).childNodes[0]
          cell = th
          let width = 'stale'
          Object.defineProperty(th.style, 'width', { get: () => width, set: (v: string) => { width = v; cleared = true } })
          Object.defineProperty(th, 'className', { get: () => th.attributes.class })
          Object.defineProperty(el, 'firstElementChild', { get: () => ({ tHead: { rows: [{ cells: [th] }] } }) })
          Object.assign(el, { scrollWidth: 0, scrollLeft: 0 })
        }
        ;(bodyRef as { current: HTMLDivElement | null }).current = el
      }
      return createElement('div', { ref: containerRef }, createElement('div', { ref: measured }, createElement(Th, { width: 96 })))
    }
    const m = await mount(createElement(Fitted))
    expect(cleared, 'the fit ran over the cell').toBe(true)
    expect(cell?.style.width).toBe('')
    expect(cell?.style['--col-width']).toBe('96px')
    expect(cell?.attributes.class).toContain('w-(--col-width)')
    await m.unmount()
  })
})
