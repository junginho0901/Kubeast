import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const screen = vi.hoisted(() => ({ kind: 'parca', reads: [] as boolean[], answer: undefined as { lanes: unknown[] } | undefined, wins: [] as unknown[] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('../strings', () => ({}))
vi.mock('react-router-dom', () => ({ useSearchParams: () => [new URLSearchParams('from=now-5m&to=now'), () => undefined] }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', () => ({
  useObsSources: () => ({ profiles: { choices: [{ name: 'a', kind: screen.kind, default: true }] } }),
}))
const CPU = 'parca_agent:cpu:nanoseconds:cpu:nanoseconds:delta'
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[]; enabled?: boolean }) => {
    if (o.queryKey[2] === 'flamechart') {
      screen.reads.push(!!o.enabled)
      if (o.enabled) screen.wins.push(o.queryKey[5])
    }
    return {
      data: o.queryKey[2] === 'types' ? { types: [{ id: CPU, name: 'cpu' }] } : o.queryKey[2] === 'flamechart' && o.enabled ? screen.answer : undefined,
      error: null, isError: false, isFetching: false, isLoading: false, isPending: false, refetch: () => undefined,
    }
  },
}))

import ProfilesView from './ProfilesView'

beforeEach(() => {
  screen.kind = 'parca'
  screen.reads = []
  screen.answer = undefined
  screen.wins = []
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const draw = () => fakeRender(() => ProfilesView())
const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)[0]?.props

describe('the flame chart on the Profiles screen', () => {
  it('is not offered for a Pyroscope store', () => {
    screen.kind = 'pyroscope'
    expect(byId(draw(), 'profiles-chart-section')).toBeUndefined()
    expect(screen.reads).not.toContain(true)
  })

  it('reads for a Parca store only once its button is pressed', () => {
    ;(byId(draw(), 'profiles-pod')!.onChange as (e: unknown) => void)({ target: { value: 'web-0' } })
    const button = byId(draw(), 'profiles-chart-run')!
    expect(button.disabled).toBe(false)
    expect(screen.reads).not.toContain(true)
    ;(button.onClick as () => void)()
    screen.reads = []
    draw()
    expect(screen.reads).toContain(true)
  })
})

describe('a drawn flame chart when the choices change', () => {
  it('keeps what it was read for above it and says the choices have changed', () => {
    screen.answer = { lanes: [{ labels: {} }] }
    const fill = (pod: string) => (byId(draw(), 'profiles-pod')!.onChange as (e: unknown) => void)({ target: { value: pod } })
    const of = () => elementsOf(draw(), (p) => p.of !== undefined && p.answer !== undefined)[0]?.props.of
    fill('web-0')
    ;(byId(draw(), 'profiles-chart-run')!.onClick as () => void)()
    expect(of()).toMatchObject({ pod: 'web-0', type: CPU })
    expect(byId(draw(), 'profiles-chart-stale')).toBeUndefined()
    fill('web-1')
    expect(of()).toMatchObject({ pod: 'web-0' })
    expect(byId(draw(), 'profiles-chart-stale')).toBeDefined()
  })
})

describe('the flame chart read with other choices', () => {
  it('is drawn anew, so that nothing picked in the last one stays', () => {
    screen.answer = { lanes: [{ labels: {} }] }
    const read = (pod: string) => {
      ;(byId(draw(), 'profiles-pod')!.onChange as (e: unknown) => void)({ target: { value: pod } })
      ;(byId(draw(), 'profiles-chart-run')!.onClick as () => void)()
      return (elementsOf(draw(), (p) => p.of !== undefined && p.answer !== undefined)[0] as unknown as { key: string | null }).key
    }
    const first = read('web-0')
    const second = read('web-1')
    expect(first).toBeTruthy()
    expect(second).not.toBe(first)
    expect(read('web-0')).not.toBe(second)
  })
})

describe('one step of a flame chart', () => {
  const view = () => elementsOf(draw(), (p) => p.of !== undefined && p.answer !== undefined)[0]?.props
  const read = () => {
    screen.answer = { lanes: [{ labels: {} }] }
    ;(byId(draw(), 'profiles-pod')!.onChange as (e: unknown) => void)({ target: { value: 'web-0' } })
    ;(byId(draw(), 'profiles-chart-run')!.onClick as () => void)()
    draw()
  }

  it('is read by itself, and the whole range comes back', () => {
    read()
    const whole = screen.wins.at(-1)
    expect(byId(draw(), 'profiles-chart-whole')).toBeUndefined()
    ;(view()!.onStep as (w: unknown) => void)({ fromMs: 60_000, toMs: 120_000 })
    draw()
    expect(screen.wins.at(-1)).toEqual({ fromMs: 60_000, toMs: 120_000 })
    expect(byId(draw(), 'profiles-chart-stale')).toBeUndefined()
    // a step of the step keeps the way back to the first range
    ;(view()!.onStep as (w: unknown) => void)({ fromMs: 65_000, toMs: 70_000 })
    ;(byId(draw(), 'profiles-chart-whole')!.onClick as () => void)()
    draw()
    expect(screen.wins.at(-1)).toEqual(whole)
    expect(byId(draw(), 'profiles-chart-whole')).toBeUndefined()
  })

  it('moves the focus to the way back once a step is read, and to the picked bar on the way back', () => {
    read()
    expect(view()!.focusAt).toBeUndefined()
    const step = (at: number) => (view()!.onStep as (w: unknown, at: number) => void)({ fromMs: 60_000, toMs: 60_000 + at }, at)
    step(7)
    const focus = vi.fn()
    // the fake draws no DOM: the button's ref is filled by hand before the next step
    ;(byId(draw(), 'profiles-chart-whole')!.ref as { current: unknown }).current = { focus }
    step(2)
    draw()
    expect(focus).toHaveBeenCalledTimes(1)
    ;(byId(draw(), 'profiles-chart-whole')!.onClick as () => void)()
    // the bar picked in the whole range, not the one picked in a step of it
    expect(view()!.focusAt).toBe(7)
  })

  it('hands the drawing the same props while a field is typed in, so it is not drawn again', () => {
    read()
    const before = view()!
    ;(byId(draw(), 'profiles-pod')!.onChange as (e: unknown) => void)({ target: { value: 'web-0x' } })
    const after = view()!
    expect(Object.keys(after).sort()).toEqual(['answer', 'focusAt', 'of', 'onStep'])
    for (const k of Object.keys(after)) expect(after[k], k).toBe(before[k])
  })
})
