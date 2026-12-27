import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const address = vi.hoisted(() => ({ params: new URLSearchParams(), sets: 0, keys: [] as unknown[][] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('../strings', () => ({}))
// the address is a state of its own here: what the screen writes is what it reads on the next render
vi.mock('react-router-dom', () => ({
  useSearchParams: () => [address.params, (next: URLSearchParams) => { address.params = new URLSearchParams(next); address.sets += 1 }],
}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', () => ({
  useObsSources: () => ({ profiles: { choices: [{ name: 'a', default: true }, { name: 'b' }] } }),
}))
const TYPES = [{ id: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', name: 'cpu' }, { id: 'memory:inuse_space:bytes:space:bytes', name: 'memory' }]
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => (address.keys.push(o.queryKey), {
    data: o.queryKey[2] === 'types' ? { types: TYPES } : undefined,
    error: null, isError: false, isFetching: false, isLoading: false, isPending: false, refetch: () => undefined,
  }),
}))

import { holdPerson } from '@/services/personStorage'
import ProfilesView from './ProfilesView'
import { formatTime } from '../zoneTime'

beforeEach(() => {
  address.params = new URLSearchParams()
  address.sets = 0
  vi.useFakeTimers()
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const draw = () => {
  vi.stubGlobal('window', globalThis)
  return fakeRender(() => ProfilesView())
}
const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)[0]!.props
const dropdownValue = (tree: unknown, label: string) => elementsOf(tree, (p) => p.ariaLabel === label)[0]!.props.value
const open = (query: string) => {
  address.params = new URLSearchParams(query)
  return draw()
}

describe('the Profiles screen opened from an address', () => {
  it('shows the first type, and writes none, for a type the store does not list', () => {
    const tree = open('ptype=nope')
    expect(dropdownValue(tree, 'dashboards.profiles.type')).toBe(TYPES[0].id)
    expect(address.params.get('ptype')).toBeNull()
  })

  it('shows the default store, and writes none, for a store the cluster does not list', () => {
    const tree = open('psrc=zzz&ptype=nope')
    expect(dropdownValue(tree, 'dashboards.profiles.store')).toBe('a')
    expect(address.params.get('psrc')).toBeNull()
  })

  it('keeps a store and a type the lists do hold', () => {
    const tree = open(`psrc=b&ptype=${encodeURIComponent(TYPES[1].id)}`)
    expect(dropdownValue(tree, 'dashboards.profiles.store')).toBe('b')
    expect(dropdownValue(tree, 'dashboards.profiles.type')).toBe(TYPES[1].id)
    expect(address.params.get('psrc')).toBe('b')
    expect(address.params.get('ptype')).toBe(TYPES[1].id)
  })
})

describe('a named filter saved on the Profiles screen', () => {
  it('takes the label typed and not yet added', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
    const change = (id: string, value: string) => { (byId(draw(), id).onChange as (e: unknown) => void)({ target: { value } }); draw() }
    // the label box gives its text, not an event
    const typeLabel = (value: string) => { (byId(draw(), 'profiles-label').onChange as (v: string) => void)(value); draw() }
    draw()
    holdPerson('p1')
    typeLabel('env=prod')
    change('profiles-preset-name', 'mine')
    ;(byId(draw(), 'profiles-preset-save').onClick as () => void)()
    expect(JSON.parse(kept.get('kubeast.dashboards.profileFilters:p1') ?? '[]')).toEqual([{ name: 'mine', service: '', pod: '', labels: ['env=prod'] }])
    expect(byId(draw(), 'profiles-label').value).toBe('')
  })
})

describe('Run on the Profiles screen', () => {
  it('reads with the label typed and not yet added, and shows it as added', () => {
    const typeLabel = (value: string) => { (byId(draw(), 'profiles-label').onChange as (v: string) => void)(value); draw() }
    draw()
    typeLabel('env=prod')
    address.keys = []
    const form = elementsOf(draw(), (_p, type) => type === 'form')[0]!.props
    ;(form.onSubmit as (e: unknown) => void)({ preventDefault: () => {} })
    draw()
    const read = address.keys.filter((k) => k[2] === 'render' && k[4]).pop()
    expect((read?.[4] as { labels?: string[] }).labels).toEqual(['env=prod'])
    expect(byId(draw(), 'profiles-label').value).toBe('')
  })
})

describe('a second range typed on a page in a zone of its own', () => {
  const type = (id: string, value: string) => { (byId(draw(), id).onChange as (e: unknown) => void)({ target: { value } }); draw() }
  const submit = () => {
    const form = elementsOf(draw(), (_p, type) => type === 'form')[0]!.props
    ;(form.onSubmit as (e: unknown) => void)({ preventDefault: () => {} })
    draw()
  }
  const reads = () => address.keys.filter((k) => k[2] === 'render' && k[4])

  it('is read as that zone when Run comes before the field is left', () => {
    open('tz=utc&pcmp=1&pbfrom=now-2h&pbto=now-1h')
    type('profiles-b-from', '2026-01-01 10:00')
    type('profiles-b-to', '2026-01-01 11:00')
    address.keys = []
    submit()
    expect(JSON.stringify(reads())).toContain(String(Date.UTC(2026, 0, 1, 10)))
    expect(byId(draw(), 'profiles-b-from').value).toBe('2026-01-01 10:00:00')
  })

  it('is not read while it names a time the zone skips, and says why', () => {
    open('tz=Europe%2FBerlin&pcmp=1&pbfrom=now-2h&pbto=now-1h')
    type('profiles-b-from', '2026-03-29 02:30')
    type('profiles-b-to', '2026-03-29 04:00')
    ;(byId(draw(), 'profiles-b-from').onBlur as () => void)()
    address.keys = []
    submit()
    expect(reads()).toEqual([])
    expect(byId(draw(), 'profiles-b-from').value).toBe('2026-03-29 02:30')
    expect(byId(draw(), 'profiles-b-from')['aria-invalid']).toBe(true)
    expect(byId(draw(), 'profiles-run').disabled).toBe(true)
    expect(byId(draw(), 'profiles-b-problem').children).toBe('dashboards.view.problem.skipped')
  })
})

describe('the Profiles address while a word is typed', () => {
  it('is written once, 250 ms after the last key, and no longer than it reads', () => {
    draw()
    const type = (value: string) => { (byId(draw(), 'profiles-search').onValueChange as (v: string) => void)(value); draw() }
    type('a')
    vi.advanceTimersByTime(100)
    type('ab')
    vi.advanceTimersByTime(100)
    type('q'.repeat(300))
    vi.advanceTimersByTime(249)
    draw()
    expect(address.sets).toBe(0)
    vi.advanceTimersByTime(1)
    draw()
    draw()
    expect(address.sets).toBe(1)
    expect(address.params.get('pq')).toHaveLength(200)
  })
})

describe('a window picked on the strip', () => {
  it('fills the second range and turns the comparison on', () => {
    const tree = draw()
    const from = Date.UTC(2026, 0, 1, 0, 0, 0)
    const strip = elementsOf(tree, (p) => typeof p.onPick === 'function' && typeof p.fromMs === 'number')[0]!.props
    ;(strip.onPick as (w: { fromMs: number; toMs: number }) => void)({ fromMs: from, toMs: from + 3_600_000 })
    const next = draw()
    expect(elementsOf(next, (p) => p.testId === 'profiles-compare')[0]!.props.on).toBe(true)
    // the fields show the moments on the page's clock
    expect(byId(next, 'profiles-b-from').value).toBe(formatTime(from))
    expect(byId(next, 'profiles-b-to').value).toBe(formatTime(from + 3_600_000))
  })
})

// the range is chosen on the screen, with the picker the other query screens have
describe('the time range of the Profiles screen', () => {
  const picker = () => elementsOf(draw(), (p) => typeof p.onRange === 'function')[0]!.props
  const choose = (from: string, to: string) => { (picker().onRange as (r: { from: string; to: string }) => void)({ from, to }); draw(); draw() }
  const reads = (kind: string) => address.keys.filter((k) => k[2] === kind && k[4])
  const run = () => {
    const form = elementsOf(draw(), (_p, type) => type === 'form')[0]!.props
    ;(form.onSubmit as (e: unknown) => void)({ preventDefault: () => {} })
    draw()
  }

  it('is in the page head, shows the address’s range and writes the one chosen there', () => {
    open('from=now-3h&to=now&service=api')
    expect(picker().range).toEqual({ from: 'now-3h', to: 'now' })
    address.keys = []
    choose('now-5m', 'now')
    expect([address.params.get('from'), address.params.get('to'), address.params.get('service')]).toEqual(['now-5m', 'now', 'api'])
    expect(picker().range).toEqual({ from: 'now-5m', to: 'now' })
    // nothing is read before Run
    expect(reads('render')).toEqual([])
    ;(picker().onTimezone as (z: string) => void)('utc')
    draw()
    expect([address.params.get('tz'), picker().timezone]).toEqual(['utc', 'utc'])
  })

  it('reads the profile on screen again over the range chosen', () => {
    draw()
    run()
    const from = Date.UTC(2026, 0, 1)
    address.keys = []
    choose(String(from), String(from + 60_000))
    expect(reads('render').filter((k) => k[5]).at(-1)![5]).toEqual({ fromMs: from, toMs: from + 60_000 })
  })
})
