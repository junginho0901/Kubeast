import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
const tags = vi.hoisted(() => vi.fn())
vi.mock('../../api', () => ({ queryApi: {}, traceApi: { tags } }))
vi.mock('../../queries', () => ({ dashboardQueries: { run: <T,>(f: () => Promise<T>) => f() } }))

import SuggestInput from '@/components/SuggestInput'
import { completionSource } from '../source'
import TempoBuilderPanel from './TempoBuilderPanel'

// What the trace builder reads, counted as the panel renders: nothing on opening and while typing, one read as a box is
// first focused, and the same box focused again is served from what it already holds.

const tick = () => new Promise((r) => setTimeout(r, 0))
// no cache here: every read the panel asks for reaches the api, so the count is the panel's own
const through = () => <T,>(_key: unknown[], f: () => Promise<T>): Promise<T> => f()
const label = (t: string) => `dashboards.explore.tools.${t}`
const box = (tree: unknown, name: string) => elementsOf(tree, (p, type) => type === SuggestInput && p['aria-label'] === label(name))[0]

beforeEach(() => {
  fakeUnmount()
  tags.mockReset()
  tags.mockResolvedValue({ values: ['cart'], scopes: { span: ['http.route'] } })
})

describe('the trace builder reads', () => {
  const render = (source: string) => {
    const src = completionSource({ store: 'tempo', cluster: 'c', source, fromMs: 0, toMs: 3_600_000, read: through() })
    return () => fakeRender(() => TempoBuilderPanel({ source: src, value: '', onChange: () => {}, onRun: () => {}, attempted: 0 }))
  }

  it('nothing on opening, one read at the first focus, nothing while typing, and one for a box focused twice', async () => {
    const draw = render('')
    draw()
    await tick()
    expect(tags).toHaveBeenCalledTimes(0)
    const focus = (name: string) => (box(draw(), name).props.onFocus as () => void)()
    focus('service')
    await tick()
    expect(tags).toHaveBeenCalledTimes(1)
    for (let i = 1; i <= 20; i++) {
      ;(box(draw(), 'service').props.onChange as (v: string) => void)('cart'.slice(0, i % 5))
      await tick()
    }
    expect(tags).toHaveBeenCalledTimes(1)
    focus('service')
    focus('service')
    await tick()
    expect(tags).toHaveBeenCalledTimes(1)
    focus('spanName')
    await tick()
    expect(tags).toHaveBeenCalledTimes(2)
  })

  it('gives no name lists for a named source other than the console default, so the boxes are typed in', async () => {
    const src = completionSource({ store: 'tempo', cluster: 'c', source: 'other-tempo', fromMs: 0, toMs: 1, read: through() })
    expect(src.traceNames).toBeUndefined()
    const tree = fakeRender(() => TempoBuilderPanel({ source: src, value: '', onChange: () => {}, onRun: () => {}, attempted: 0 }))
    ;(box(tree, 'service').props.onFocus as () => void)()
    await tick()
    expect(tags).not.toHaveBeenCalled()
  })
})
