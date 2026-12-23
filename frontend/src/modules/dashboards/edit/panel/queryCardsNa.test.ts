import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Query } from '../../model'
import QueryCards from './QueryCards'
import QueryCardStatus from './QueryCardStatus'

// PS-K2: the error's first line can be copied, and a query is removable only while another stays.

type El = { type: unknown; props: Record<string, unknown> }
const A: Query = { refId: 'A', store: 'prometheus', expr: 'up' }
const B: Query = { refId: 'B', store: 'prometheus', expr: 'down' }
const draw = (queries: Query[]) => fakeRender(() => QueryCards({
  queries, cluster: 'c1', logStore: 'loki', source: {} as never, completion: {} as never, modes: {}, stale: false, problem: () => undefined,
  onChange: vi.fn(), onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn(),
}))
const removes = (queries: Query[]) => elementsOf(draw(queries), (p) => p['data-testid'] === 'panel-query-remove') as El[]

afterEach(() => { fakeUnmount(); vi.unstubAllGlobals() })

describe('the remove button', () => {
  it('is not there for the only query and is there for each of two', () => {
    expect(removes([A])).toHaveLength(0)
    expect(removes([A, B])).toHaveLength(2)
  })
})

describe('the error line', () => {
  it('has a button that copies the whole error', () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const [button] = elementsOf(fakeRender(() => QueryCardStatus({ status: { refId: 'A', reading: false, error: 'parse error: unexpected )' } })), (p) => p['data-testid'] === 'panel-query-error-copy') as El[]
    ;(button.props.onClick as () => void)()
    expect(writeText).toHaveBeenCalledWith('parse error: unexpected )')
  })
  it('has none when the read went well', () => {
    expect(elementsOf(fakeRender(() => QueryCardStatus({ status: { refId: 'A', reading: false, series: 2, tookMs: 5 } })), (p) => p['data-testid'] === 'panel-query-error-copy')).toHaveLength(0)
  })
})

describe('the store-change notice (review #4)', () => {
  it('does not come back on a new card that takes the removed card\'s letter', () => {
    const notes = (queries: Query[]) => elementsOf(draw(queries), (p) => p['data-testid'] === 'panel-query-store-moved')
    const stores = (queries: Query[]) => elementsOf(draw(queries), (p) => p.testId === 'panel-query-store') as El[]
    ;(stores([A, B])[1].props.onChange as (s: string) => void)('loki')
    expect(notes([A, B])).toHaveLength(1)
    ;(removes([A, B])[1].props.onClick as () => void)()
    const add = (queries: Query[]) => (elementsOf(draw(queries), (p) => p['data-testid'] === 'panel-query-add')[0] as El).props.onClick as () => void
    add([A])()
    expect(notes([A, { refId: 'B', store: 'prometheus', expr: '' }])).toHaveLength(0)
  })
})

describe('the error copy mark (review #7)', () => {
  it('belongs to the error that was copied', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(() => Promise.resolve()) } })
    const status = (error: string) => fakeRender(() => QueryCardStatus({ status: { refId: 'A', reading: false, error } }))
    const button = (error: string) => elementsOf(status(error), (p) => p['data-testid'] === 'panel-query-error-copy')[0] as El
    ;(button('one').props.onClick as () => void)()
    await new Promise((r) => setTimeout(r, 0))
    expect(button('one').props['aria-label']).toBe('dashboards.edit.qcard.errorCopied')
    expect(button('two').props['aria-label']).toBe('dashboards.edit.qcard.copyError')
  })
})
