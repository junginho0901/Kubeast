import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }),
}))

import PromQueryBuilder from './PromQueryBuilder'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import SearchPicker from '../SearchPicker'
import { filterPickerItems, pickerMove } from '../pickerList'
import { useDebounced } from '../useDebounced'
import { builderSource, type BuilderSource } from './source'
import type { CompletionSource } from '../../explore/source'

// The builder as it first draws: the mode it is in, the note for a query it cannot hold, and the form or the code box
// it shows. (Parts below it draw when React runs them; their data comes from source.test.ts and promql.test.ts.)

afterEach(() => fakeUnmount())

const source: BuilderSource = {
  metrics: async () => ({ items: [], truncated: false }),
  labelNames: async () => ({ items: [], truncated: false }),
  labelValues: async () => ({ items: [], truncated: false }),
  reads: () => 0,
}
const completion: CompletionSource = { suggest: async () => ({ items: [] }) }

const draw = (value: string, extra: Record<string, unknown> = {}) =>
  fakeRender(() => PromQueryBuilder({ value, onChange: () => {}, onRun: () => {}, source, completion, ...extra }))
const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id || p.testId === id)

// the Builder | Code switch: its chosen value and its two segments
const modeSwitch = (tree: unknown) => {
  const [el] = elementsOf(tree, (_p, type) => type === SegmentedControl)
  const props = (el as unknown as { props: { value: string; onValueChange: (v: string) => void; options: { value: string; disabled?: boolean; testId?: string }[] } }).props
  const [builder, code] = props.options
  expect([builder.testId, code.testId]).toEqual(['prom-builder-mode-builder', 'prom-builder-mode-code'])
  return { ...props, builder, code }
}

describe('the query builder as it opens', () => {
  it('shows the form for a query it holds, with the mode switch on Builder', () => {
    const tree = draw('sum(rate(x_total[5m]))')
    expect(byId(tree, 'prom-builder-form')).toHaveLength(1)
    expect(byId(tree, 'prom-builder-code')).toHaveLength(0)
    expect(byId(tree, 'prom-builder-unsupported')).toHaveLength(0)
    expect(modeSwitch(tree).value).toBe('builder')
    expect(textsOf(byId(tree, 'prom-builder-query')[0])).toEqual(['sum(rate(x_total[5m]))'])
  })

  it('shows an empty form for no query at all', () => {
    const tree = draw('')
    expect(byId(tree, 'prom-builder-form')).toHaveLength(1)
    expect(textsOf(byId(tree, 'prom-builder-query')[0])).toEqual(['—'])
  })

  it('keeps a query it cannot hold as code and says why, the switch to Builder disabled', () => {
    const tree = draw('rate(x[5m:1m])')
    expect(byId(tree, 'prom-builder-form')).toHaveLength(0)
    expect(byId(tree, 'prom-builder-code')).toHaveLength(1)
    const note = byId(tree, 'prom-builder-unsupported')[0]
    expect(note.props['data-code']).toBe('subquery')
    expect(modeSwitch(tree).builder.disabled).toBe(true)
    expect(modeSwitch(tree).value).toBe('code')
  })

  it('shows the code box when the mode asked is code, whatever the query', () => {
    const tree = draw('up', { mode: 'code' })
    expect(byId(tree, 'prom-builder-code')).toHaveLength(1)
    expect(byId(tree, 'prom-builder-unsupported')).toHaveLength(0)
  })

  it('tells the editor which mode was asked for', () => {
    const asked: string[] = []
    const tree = draw('up', { mode: 'builder', onModeChange: (m: string) => asked.push(m) })
    modeSwitch(tree).onValueChange('code')
    expect(asked).toEqual(['code'])
  })

  it('offers the explanation switch where a query is held', () => {
    expect(byId(draw('up'), 'prom-builder-explain-toggle')).toHaveLength(1)
    expect(byId(draw('rate(x[5m:1m])'), 'prom-builder-explain-toggle')).toHaveLength(0)
  })
})

describe('the search list', () => {
  const items = [
    { value: 'node_cpu_seconds_total', label: 'node_cpu_seconds_total', hint: 'counter' },
    { value: 'node_memory_free_bytes', label: 'node_memory_free_bytes', hint: 'gauge' },
    { value: 'http_cpu_wait', label: 'http_cpu_wait' },
  ]

  it('finds by every word in the name or the hint, a name that begins with the word first', () => {
    expect(filterPickerItems(items, 'cpu').map((i) => i.value)).toEqual(['node_cpu_seconds_total', 'http_cpu_wait'])
    expect(filterPickerItems(items, 'http').map((i) => i.value)).toEqual(['http_cpu_wait'])
    expect(filterPickerItems(items, 'node gauge').map((i) => i.value)).toEqual(['node_memory_free_bytes'])
    expect(filterPickerItems(items, 'NODE_CPU').map((i) => i.value)).toEqual(['node_cpu_seconds_total'])
    expect(filterPickerItems(items, '')).toBe(items)
    expect(filterPickerItems(items, 'zzz')).toEqual([])
  })

  it('moves the highlight round the list', () => {
    expect([pickerMove(0, 3, 'ArrowDown'), pickerMove(2, 3, 'ArrowDown'), pickerMove(0, 3, 'ArrowUp'), pickerMove(1, 3, 'Home'), pickerMove(0, 3, 'End'), pickerMove(1, 3, 'x'), pickerMove(0, 0, 'ArrowDown')]).toEqual([1, 0, 2, 0, 2, 1, 0])
  })

  it('draws closed with its placeholder, then the picked item', () => {
    const closed = (value: string) => fakeRender(() => SearchPicker({ items, value, onPick: () => {}, placeholder: 'Pick', searchPlaceholder: 's', ariaLabel: 'Metric', emptyText: 'none', testId: 'p' }))
    // the closed field is a FieldButton: an empty value shows the placeholder
    expect(byId(closed(''), 'p')[0].props).toMatchObject({ value: '', placeholder: 'Pick' })
    expect(byId(closed('http_cpu_wait'), 'p')[0].props.value).toBe('http_cpu_wait')
    expect(byId(closed(''), 'p')[0].props.open).toBe(false)
  })
})

describe('a read that waits for the typing to stop', () => {
  it('takes a value only after it stayed the same for the time given', async () => {
    let word = 'a'
    const run = () => fakeRender(() => useDebounced(word, 20))
    expect(run()).toBe('a')
    word = 'ab'
    expect(run()).toBe('a')
    word = 'abc'
    expect(run()).toBe('a')
    await new Promise((r) => setTimeout(r, 40))
    expect(run()).toBe('abc')
  })
})

describe('a metric whose targets report different types', () => {
  const told = async (extra: Record<string, unknown>) => {
    const items = [{ name: 'x_total', type: 'counter', help: 'h', ...extra }]
    const own: BuilderSource = { ...source, metrics: async () => ({ items, truncated: false }) }
    fakeUnmount()
    // the form is a part of its own, which runs when React draws it: found by its state and drawn here
    const [form] = elementsOf(draw('x_total', { source: own }), (p, type) => typeof type === 'function' && 'state' in p && 'depth' in p)
    const part = form as unknown as { type: (p: unknown) => unknown; props: unknown }
    fakeUnmount()
    const run = () => part.type(part.props)
    fakeRender(run)
    await new Promise((done) => setTimeout(done, 0))
    // the line under the metric is the one that ends with its help
    return textsOf(fakeRender(run)).find((line) => line.endsWith(' · h'))
  }

  it('is said to differ, and no one type is named', async () => {
    expect(await told({})).toBe('dashboards.builder.kind.counter · h')
    expect(await told({ types_differ: true })).toBe('dashboards.builder.typesDiffer · h')
  })
})

describe('the kind the builder goes by', () => {
  // a part of the builder, found among what a draw hands React and drawn as React would, twice: the second sees what was read
  const part = async (tree: unknown, match: (p: Record<string, unknown>) => boolean) => {
    const [found] = elementsOf(tree, (p, type) => typeof type === 'function' && match(p))
    const one = found as unknown as { type: (p: unknown) => unknown; props: unknown }
    fakeUnmount()
    const run = () => one.type(one.props)
    fakeRender(run)
    await new Promise((done) => setTimeout(done, 0))
    return fakeRender(run)
  }
  const holding = (info: Record<string, unknown> & { name: string }): BuilderSource => ({ ...source, metrics: async () => ({ items: [info], truncated: false }) })

  it('is the ending of the name when the targets report different types', async () => {
    fakeUnmount()
    const form = await part(draw('lat_count', { source: holding({ name: 'lat_count', type: 'summary', types_differ: true }) }), (p) => 'state' in p && 'depth' in p)
    const [operations] = elementsOf(form, (p) => String(p.testId).endsWith('-add-operation'))
    const items = operations.props.items as { value: string; recommended?: boolean }[]
    expect(items.filter((i) => i.recommended).map((i) => i.value)).toContain('rate')
  })

  const noteOf = async (value: string, info: Record<string, unknown> & { name: string }) => {
    fakeUnmount()
    const run = () => PromQueryBuilder({ value, onChange: vi.fn(), onRun: vi.fn(), source: holding(info), completion, mode: 'code' })
    const [toggle] = byId(fakeRender(run), 'prom-builder-explain-toggle')
    ;(toggle.props.onCheckedChange as (on: boolean) => void)(true)
    const explanation = await part(fakeRender(run), (p) => 'state' in p && !('depth' in p))
    const [ask] = elementsOf(explanation, (p) => p.testId === 'prom-builder-explain-ai')
    return (ask.props.request as () => { note: Record<string, unknown> })().note
  }

  it('in the note of the AI explanation is said to differ, never a type taken from the name', async () => {
    const note = await noteOf('sum(jobs_total)', { name: 'jobs_total', type: 'gauge', types_differ: true })
    expect(note.metric_kind).toBe('differs between targets')
    expect(note.warnings).toBeUndefined()
  })

  it('is left out of the note where the store keeps none', async () => {
    const note = await noteOf('sum(jobs_total)', { name: 'jobs_total', type: 'unknown' })
    expect(note.metric_kind).toBeUndefined()
    expect(note.warnings).toBeUndefined()
  })

  it('is of the cluster and store the builder reads now, and of none while that is being read', async () => {
    fakeUnmount()
    const holds = (cluster: string, type: string, store?: string) => builderSource({ cluster, store, read: (_key, read) => read(), api: { metrics: async () => ({ metrics: [{ name: 'jobs_total', type }] }) } as never })
    let from = holds('a', 'gauge')
    const run = () => PromQueryBuilder({ value: 'sum(jobs_total)', onChange: vi.fn(), onRun: vi.fn(), source: from, completion, mode: 'code' })
    const [toggle] = byId(fakeRender(run), 'prom-builder-explain-toggle')
    ;(toggle.props.onCheckedChange as (on: boolean) => void)(true)
    const [found] = elementsOf(fakeRender(run), (p, type) => typeof type === 'function' && 'state' in p && !('depth' in p))
    const explain = found as unknown as { type: (p: unknown) => unknown; props: Record<string, unknown> }
    fakeUnmount()
    const kind = () => {
      const [ask] = elementsOf(fakeRender(() => explain.type({ ...explain.props, source: from })), (p) => p.testId === 'prom-builder-explain-ai')
      return (ask.props.request as () => { note: Record<string, unknown> })().note.metric_kind
    }
    const read = async () => { kind(); await new Promise((done) => setTimeout(done, 0)); return kind() }
    expect(await read()).toBe('gauge')
    from = holds('b', 'counter')
    expect(kind()).toBeUndefined()
    expect(await read()).toBe('counter')
    from = holds('b', 'summary', 'other')
    expect(await read()).toBe('summary')
  })

  it('is read once for a name typed with the explanation open, after the typing stops', async () => {
    fakeUnmount()
    const metrics = vi.fn(async () => ({ items: [], truncated: false }))
    const run = () => PromQueryBuilder({ value: 'up', onChange: vi.fn(), onRun: vi.fn(), source: { ...source, metrics }, completion, mode: 'code' })
    const [toggle] = byId(fakeRender(run), 'prom-builder-explain-toggle')
    ;(toggle.props.onCheckedChange as (on: boolean) => void)(true)
    const [found] = elementsOf(fakeRender(run), (p, type) => typeof type === 'function' && 'state' in p && !('depth' in p))
    const explain = (found as unknown as { type: (p: unknown) => unknown }).type
    fakeUnmount()
    vi.useFakeTimers()
    try {
      const typed = (metric: string) => fakeRender(() => explain({ state: { metric, labels: [], operations: [] }, source: { ...source, metrics } }))
      typed('')
      const name = 'jobs_total'
      for (let n = 1; n <= name.length; n++) {
        typed(name.slice(0, n))
        await vi.advanceTimersByTimeAsync(100)
      }
      expect(metrics).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      typed(name)
      await vi.advanceTimersByTimeAsync(0)
      typed(name)
      expect(metrics.mock.calls).toEqual([[name]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('in the note of the AI explanation is the store type, not what the name ends with', async () => {
    fakeUnmount()
    const run = () => PromQueryBuilder({ value: 'sum(pool_threads_count)', onChange: vi.fn(), onRun: vi.fn(), source: holding({ name: 'pool_threads_count', type: 'gauge' }), completion, mode: 'code' })
    const [toggle] = byId(fakeRender(run), 'prom-builder-explain-toggle')
    ;(toggle.props.onCheckedChange as (on: boolean) => void)(true)
    const explanation = await part(fakeRender(run), (p) => 'state' in p && !('depth' in p))
    const [ask] = elementsOf(explanation, (p) => p.testId === 'prom-builder-explain-ai')
    const { note } = (ask.props.request as () => { note: Record<string, unknown> })()
    expect(note.metric_kind).toBe('gauge')
    expect(note.warnings).toBeUndefined()
  })
})
