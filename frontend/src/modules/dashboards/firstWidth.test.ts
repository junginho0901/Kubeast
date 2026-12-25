import { afterEach, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))

import { statStepFloor } from './interval'
import { useWidth } from './screenHooks'

afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

// A panel's body is padded by 12 px on each side: clientWidth counts them, the observer's contentRect does not. Two
// first widths gave a stat over 6 hours two steps (60 s, then 90 s) and so two reads of the same query.
it('takes the first width as the observer tells it, so the reads keep one step', () => {
  let told: ((entries: { contentRect: { width: number } }[]) => void) | undefined
  vi.stubGlobal('getComputedStyle', () => ({ paddingLeft: '12px', paddingRight: '12px' }))
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: typeof told) { told = cb }
    observe() {}
    disconnect() {}
  })
  const el = { clientWidth: 368 } as HTMLElement
  const draw = () => fakeRender(() => {
    const [ref, width] = useWidth<HTMLElement>()
    ref.current = el
    return width
  })
  const first = draw()
  told?.([{ contentRect: { width: 344 } }])
  const after = draw()
  expect([first, after]).toEqual([344, 344])
  const step = (w: number) => statStepFloor(6 * 3_600_000, w, w)
  expect(step(first)).toBe(step(after))
  expect(step(368)).not.toBe(step(344))
})
