import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('../strings', () => ({}))

import RangeStrip from './RangeStrip'

afterEach(() => fakeUnmount())

const HOUR = 3_600_000
const from = Date.UTC(2026, 0, 1, 0, 0, 0)

// the bar sits 100 px from the left of the page and is 1000 px wide
const setup = () => {
  const picked = vi.fn()
  const draw = () => fakeRender(() => RangeStrip({ fromMs: from, toMs: from + HOUR, picked: null, onPick: picked }))
  const bar = (tree: unknown) => elementsOf(tree, (p) => p['data-testid'] === 'profiles-strip-bar')[0]!
  const first = bar(draw())
  const ref = (first.props.ref ?? (first as unknown as { ref?: unknown }).ref) as { current: unknown }
  ref.current = { getBoundingClientRect: () => ({ left: 100, width: 1000 }) }
  const fire = (name: 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', clientX: number) => {
    const handler = bar(draw()).props[name] as (e: unknown) => void
    handler({ clientX, pointerId: 1, currentTarget: { setPointerCapture: () => undefined } })
  }
  const shown = () => elementsOf(draw(), (p) => p['data-testid'] === 'profiles-strip-picked')[0]?.props.style
  return { picked, fire, shown }
}

describe('the range strip dragged', () => {
  it('picks the part of the range under the drag, measured from the bar and not from the page', () => {
    const s = setup()
    s.fire('onPointerDown', 350)
    s.fire('onPointerMove', 600)
    expect(s.shown()).toEqual({ left: '25%', width: '25%' })
    s.fire('onPointerUp', 600)
    expect(s.picked).toHaveBeenCalledTimes(1)
    expect(s.picked).toHaveBeenCalledWith({ fromMs: from + HOUR / 4, toMs: from + HOUR / 2 })
    expect(s.shown()).toBeUndefined()
  })

  it('picks nothing for a click on one spot', () => {
    const s = setup()
    s.fire('onPointerDown', 350)
    s.fire('onPointerUp', 350)
    expect(s.picked).not.toHaveBeenCalled()
  })

  it('lets go of a drag that is cancelled', () => {
    const s = setup()
    s.fire('onPointerDown', 350)
    s.fire('onPointerMove', 600)
    s.fire('onPointerCancel', 600)
    expect(s.shown()).toBeUndefined()
    s.fire('onPointerUp', 700)
    expect(s.picked).not.toHaveBeenCalled()
  })
})
