import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const source = vi.hoisted(() => ({
  labelNames: vi.fn(async () => ({ items: ['namespace'], truncated: false })),
  labelValues: vi.fn(async () => ({ items: ['a'], truncated: false })),
  metrics: vi.fn(async () => ({ items: [], truncated: false })),
}))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('./panel/useSources', () => ({ useBuilderSources: () => ({ source, completion: {} }) }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'unknown', choices: [] } }) }))

import type { Variable } from '../model'
import { Field } from './fields'
import VariableEditor from './VariableEditor'
import { EXPR_SETTLE_MS } from './useDebounced'

// The variable editor reads the label names once the selector text has stayed the same for a moment, not on each key
// typed, and the selector box stays while it is typed in.

type El = { type: unknown; props: Record<string, unknown> }
// the controls the fields hand over as functions of their ids, with the rest of the tree
const everywhere = (tree: unknown): El[] => {
  const fields = elementsOf(tree, (_p, type) => type === Field) as El[]
  return [...elementsOf(tree, () => true), ...fields.flatMap((f) => (typeof f.props.children === 'function' ? elementsOf((f.props.children as (ids: object) => unknown)({}), () => true) : []))] as El[]
}
const variable: Variable = { name: 'ns', kind: 'query', query: { fn: 'label_values', label: 'namespace', expr: 'up{job="x"}' } } as Variable
const draw = () => fakeRender(() => VariableEditor({ variable, otherNames: [], cluster: 'c1', onApply: vi.fn(), onClose: vi.fn() }))
const find = (testId: string) => everywhere(draw()).find((e) => e.props['data-testid'] === testId || e.props.testId === testId)
const type = (text: string) => (find('variable-expr')!.props.onChange as (e: unknown) => void)({ target: { value: text } })
const flush = async () => { await vi.advanceTimersByTimeAsync(0) }

beforeEach(() => { vi.useFakeTimers(); for (const f of Object.values(source)) f.mockClear() })
afterEach(() => { fakeUnmount(); vi.useRealTimers() })

describe('the variable editor and the selector text', () => {
  it('reads the label names once for a run of keys, after it stops', async () => {
    ;(find('variable-label-name')!.props.onOpen as () => void)()
    draw()
    await flush()
    const before = source.labelNames.mock.calls.length
    type('n')
    type('no')
    type('node_')
    draw()
    await flush()
    expect(source.labelNames.mock.calls.length).toBe(before)
    await vi.advanceTimersByTimeAsync(EXPR_SETTLE_MS + 10)
    draw()
    await flush()
    expect(source.labelNames.mock.calls.length).toBe(before + 1)
    expect(source.labelNames).toHaveBeenLastCalledWith('node_')
  })

  it('keeps the selector box when what is typed reads as a metric name', () => {
    type('node_')
    expect(find('variable-expr')).toBeDefined()
  })
})

describe('a metric whose targets report different types, in the variable editor', () => {
  it('is listed as differing, with no one type named', async () => {
    source.metrics.mockResolvedValue({ items: [{ name: 'x', type: 'counter', types_differ: true }, { name: 'y', type: 'gauge' }], truncated: false } as never)
    type('')
    await vi.advanceTimersByTimeAsync(EXPR_SETTLE_MS + 10)
    ;(find('variable-metric')!.props.onOpen as () => void)()
    draw()
    await flush()
    const items = find('variable-metric')!.props.items as { hint?: string }[]
    expect(items.map((i) => i.hint)).toEqual(['dashboards.builder.typesDiffer', 'gauge'])
  })
})
