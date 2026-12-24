import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Query } from '../../model'
import PromQueryBuilder from '../builder/PromQueryBuilder'
import { Segmented } from '../controls'
import { Field } from '../fields'
import QueryCards from './QueryCards'
import { legendLabel } from './auto'

// The query cards: typing and picking only change the queries; a card read is the editor's to decide (onLeave), Run and
// Ctrl+Enter ask for one (onRun, onRefresh).

type El = { type: unknown; key: string | null; props: Record<string, unknown> }
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...a: unknown[]) => unknown)(...args)

const fn = () => ({ onChange: vi.fn(), onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn() })
let on = fn()
const A: Query = { refId: 'A', store: 'prometheus', expr: 'sum by (pod, namespace) (rate(container_cpu_usage_seconds_total[5m]))' }
const B: Query = { refId: 'B', store: 'prometheus', expr: '' }

const draw = (queries: Query[]) => fakeRender(() => QueryCards({
  queries, cluster: 'c1', logStore: 'loki', source: {} as never, completion: {} as never, modes: {}, stale: false, problem: () => undefined, ...on,
}))
const cardEls = (queries: Query[]) => elementsOf(draw(queries), (p) => p['data-testid'] === 'panel-query') as El[]

beforeEach(() => { on = fn() })
afterEach(() => fakeUnmount())

describe('typing and picking', () => {
  it('change the queries and read nothing', () => {
    const [builder] = elementsOf(draw([A]), (_p, type) => type === PromQueryBuilder) as El[]
    call(builder, 'onChange', 'up')
    expect(on.onChange).toHaveBeenCalledWith([{ ...A, expr: 'up' }])
    const [store] = elementsOf(draw([A]), (p) => p.testId === 'panel-query-store') as El[]
    call(store, 'onChange', 'loki')
    const [hide] = elementsOf(draw([A]), (p) => p.testId === 'panel-query-hide') as El[]
    call(hide, 'onChange', true)
    expect(on.onChange).toHaveBeenCalledTimes(3)
    expect(on.onRun).not.toHaveBeenCalled()
    expect(on.onLeave).not.toHaveBeenCalled()
    expect(on.onRefresh).not.toHaveBeenCalled()
  })

  it('leaving a card is a leave, moving inside it is nothing, and Ctrl+Enter is a run', () => {
    const [card] = cardEls([A])
    const inside = { contains: () => true }
    const outside = { contains: () => false }
    call(card, 'onBlur', { currentTarget: inside, relatedTarget: {} })
    expect(on.onLeave).not.toHaveBeenCalled()
    call(card, 'onBlur', { currentTarget: outside, relatedTarget: null })
    expect(on.onLeave).toHaveBeenCalledTimes(1)
    expect(on.onRun).not.toHaveBeenCalled()
    const keyEvent = (init: object) => ({ key: 'Enter', ctrlKey: false, metaKey: false, nativeEvent: { isComposing: false }, preventDefault: vi.fn(), ...init })
    call(card, 'onKeyDown', keyEvent({}))
    expect(on.onRun).not.toHaveBeenCalled()
    call(card, 'onKeyDown', keyEvent({ ctrlKey: true }))
    call(card, 'onKeyDown', keyEvent({ metaKey: true }))
    call(card, 'onKeyDown', keyEvent({ ctrlKey: true, nativeEvent: { isComposing: true } }))
    expect(on.onRun).toHaveBeenCalledTimes(2)
  })
})

describe('the cards', () => {
  it('are kept by their letter, so removing one leaves the others their own state', () => {
    expect(cardEls([A, B]).map((c) => c.key)).toEqual(['A', 'B'])
    expect(cardEls([B]).map((c) => c.key)).toEqual(['B'])
    expect(cardEls([A, { ...B, refId: 'A' }]).map((c) => c.key)).toEqual(['A', '#1'])
  })

  it('start a custom legend with the first label the query groups by', () => {
    // a field hands its control to a function of its ids: run it to see the control
    const legend = () => {
      const fields = elementsOf(draw([A]), (_p, type) => type === Field) as El[]
      const controls = fields.flatMap((f) => (typeof f.props.children === 'function' ? elementsOf((f.props.children as (ids: object) => unknown)({}), (_p, type) => type === Segmented) : [])) as El[]
      return controls.find((s) => s.props.label === 'dashboards.edit.panel.legend') as El
    }
    call(legend(), 'onChange', 'custom')
    expect(on.onChange).toHaveBeenCalledWith([{ ...A, legend: '{{pod}}' }])
  })

  it('name the store dropdown', () => {
    const [store] = elementsOf(draw([A]), (p) => p.testId === 'panel-query-store') as El[]
    expect(store.props.ariaLabel).toBe('dashboards.edit.panel.store')
  })
})

describe('the label a custom legend starts with', () => {
  it('is the outermost grouping, else the first filter, else pod', () => {
    expect(legendLabel('sum by (namespace) (rate(x[5m]))')).toBe('namespace')
    expect(legendLabel('sum by (pod) (sum by (namespace, pod) (x))')).toBe('pod')
    expect(legendLabel('x{job="a", pod="b"}')).toBe('job')
    expect(legendLabel('x')).toBe('pod')
    expect(legendLabel('not (a query')).toBe('pod')
  })
})

describe('the time shift field', () => {
  const hintOf = (problem: string | undefined) => {
    const card = fakeRender(() => QueryCards({
      queries: [A], cluster: 'c1', logStore: 'loki', source: {} as never, completion: {} as never, modes: {}, stale: false,
      onChange: vi.fn(), onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn(), kind: 'timeseries',
      time: { from: '', shift: 'soon' }, onTime: vi.fn(), problem: () => problem,
    }))
    const field = elementsOf(card, (p) => (p as { label?: string }).label === 'dashboards.edit.qcard.timeShift')[0] as El
    return field.props.hint
  }
  it('says an unread value once: in the error when there is one, else in the help', () => {
    expect(hintOf('unread')).toBeUndefined()
    expect(hintOf(undefined)).toBe('dashboards.edit.qcard.timeShiftUnread')
  })
})
