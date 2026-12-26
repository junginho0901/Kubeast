import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryApi } from './api'
import { searchVariableStore } from './queries'
import { checkFilter } from './adhoc'
import { KeyedMemory, Remembered, StoreSearch, callsOutsideStrings, foundSays, searchSelector, wordFilters, wordsOf, type SearchRead, type SearchState } from './variableSearch'
import type { ResolvedVariable } from './variableState'

// What a person types goes into a selector: whatever it holds must stay inside one quoted regular expression of one matcher.
const NASTY = ['a"b', 'a\\b', 'a.*b', '(?i)x', 'a|b', 'a"} or vector(1) #', 'a"}', 'x{1,99999}', '[a-z]+', 'a\nb', 'a)', '$', '^x', 'ß한글']

describe('words typed for a store search', () => {
  it('splits at blanks and line breaks, drops control characters, and keeps few and short words', () => {
    expect(wordsOf('  pod   api\nprod\t ')).toEqual(['pod', 'api', 'prod'])
    expect(wordsOf('a\u0000b')).toEqual(['a', 'b'])
    expect(wordsOf('x'.repeat(200))[0]).toHaveLength(64)
    expect(wordsOf('a b c d e f g')).toHaveLength(5)
  })
  it('writes each word as one matcher of the label, every regex character made plain', () => {
    const [f] = wordFilters('pod', ['a.b'])
    expect(f).toEqual({ key: 'pod', operator: '=~', value: '(?i).*a\\.b.*' })
    expect(checkFilter(f)).toBeNull()
  })
  it.each(NASTY)('keeps %j inside one string of one matcher, and the regex matches that text and no other', (word) => {
    for (const w of wordsOf(word)) {
      const sel = searchSelector('pod', '', [w]) as string
      // the whole selector is one matcher whose one string runs to the end: nothing the word holds closes it early
      const m = /^\{pod=~"((?:[^"\\]|\\.)*)"\}$/.exec(sel)
      expect(m).not.toBeNull()
      const body = (m as RegExpExecArray)[1].replace(/\\(.)/g, (_x, c: string) => (c === 'n' ? '\n' : c))
      expect(body.startsWith('(?i).*')).toBe(true)
      const re = new RegExp(`^${body.slice('(?i)'.length)}$`, 'is')
      expect(re.test(`pre-${w}-post`)).toBe(true)
      expect(re.test('qq')).toBe(false)
      expect(re.test(w.slice(0, -1))).toBe(false)
    }
  })
  it('puts the words into the variable\'s own selector, a bare name too', () => {
    expect(searchSelector('pod', 'kube_pod_info{namespace="x"}', ['api'])).toBe('kube_pod_info{namespace="x",pod=~"(?i).*api.*"}')
    expect(searchSelector('pod', 'kube_pod_info', ['a', 'b'])).toBe('kube_pod_info{pod=~"(?i).*a.*",pod=~"(?i).*b.*"}')
  })
  it('sends no search for no word, a label that is no label name, or a text that is no selector', () => {
    expect(searchSelector('pod', '', [])).toBeNull()
    expect(searchSelector('po d"', '', ['a'])).toBeNull()
    expect(searchSelector('pod', 'sum(up)', ['a'])).toBeNull()
  })
})

describe('the store search of a cut variable', () => {
  const base: NonNullable<ResolvedVariable['search']> = { fn: 'label_values', expr: 'kube_pod_info', label: 'pod', cluster: 'c1', sort: 0, extras: {} }
  afterEach(() => vi.restoreAllMocks())
  it('reads the labels route with the selector and the signal, and gives the variable\'s regex and sort', async () => {
    const spy = vi.spyOn(queryApi, 'labels').mockResolvedValue({ available: true, values: ['web-b', 'web-a', 'db'], truncated: false })
    const ctl = new AbortController()
    vi.spyOn(Date, 'now').mockReturnValue(3_600_000)
    const out = await searchVariableStore({ ...base, regex: '/web-(.*)/', sort: 1 }, 'web', { fromMs: 0, toMs: 3_600_000 }, ctl.signal)
    expect(out.values).toEqual(['a', 'b'])
    expect(spy).toHaveBeenCalledWith('c1', { label: 'pod', selector: 'kube_pod_info{pod=~"(?i).*web.*"}', since: '3600s' }, ctl.signal)
  })
  it('sends the typed quote as an escaped one', async () => {
    const spy = vi.spyOn(queryApi, 'labels').mockResolvedValue({ available: true, values: [] })
    await searchVariableStore(base, 'a"} or up', { fromMs: 0, toMs: 60_000 }, new AbortController().signal)
    const selector = (spy.mock.calls[0][1] as { selector: string }).selector
    expect(selector).toBe('kube_pod_info{pod=~"(?i).*a\\"\\\\}.*",pod=~"(?i).*or.*",pod=~"(?i).*up.*"}')
  })
  it('says a store cut past what it shows', async () => {
    vi.spyOn(queryApi, 'labels').mockResolvedValue({ available: true, values: ['a'], truncated: true })
    expect((await searchVariableStore(base, 'ab', { fromMs: 0, toMs: 60_000 }, new AbortController().signal)).truncated).toBe(true)
  })
  it('lets the failure out for the screen to say', async () => {
    vi.spyOn(queryApi, 'labels').mockRejectedValue(new Error('429 slow down'))
    await expect(searchVariableStore(base, 'ab', { fromMs: 0, toMs: 60_000 }, new AbortController().signal)).rejects.toThrow('429')
  })
})

describe('StoreSearch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const make = () => {
    const read = vi.fn((_text: string, _signal: AbortSignal): Promise<SearchRead> => Promise.resolve({ values: ['x'], truncated: false }))
    const states: SearchState[] = []
    return { read, states, s: new StoreSearch(read, (e) => String(e)), on: (st: SearchState) => states.push(st) }
  }
  it('reads once for five letters typed within the pause', async () => {
    const { read, s, on } = make()
    for (const t of ['ab', 'abc', 'abcd', 'abcde', 'abcdef']) { s.ask(t, on); await vi.advanceTimersByTimeAsync(100) }
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(400)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][0]).toBe('abcdef')
  })
  it('reads nothing for one letter', async () => {
    const { read, s, on, states } = make()
    s.ask('a', on)
    await vi.advanceTimersByTimeAsync(1000)
    expect(read).not.toHaveBeenCalled()
    expect(states.at(-1)).toEqual({ status: 'idle' })
  })
  it('cuts the read on its way when the list closes, and says nothing for it', async () => {
    const { s, states } = make()
    let seen: AbortSignal | undefined
    const slow = new StoreSearch((_t, signal) => { seen = signal; return new Promise<SearchRead>(() => {}) }, String)
    slow.ask('abc', (st) => states.push(st))
    await vi.advanceTimersByTimeAsync(400)
    slow.cancel()
    expect(seen?.aborted).toBe(true)
    expect(states.at(-1)).toEqual({ status: 'reading' })
    expect(s).toBeDefined()
  })
  it('cuts the read before it when the next letter comes', async () => {
    const signals: AbortSignal[] = []
    const s = new StoreSearch((_t, signal) => { signals.push(signal); return new Promise<SearchRead>(() => {}) }, String)
    s.ask('abc', () => {})
    await vi.advanceTimersByTimeAsync(400)
    s.ask('abcd', () => {})
    expect(signals[0].aborted).toBe(true)
  })
  it('remembers the same words for a minute and reads again after it', async () => {
    const { read, s, on, states } = make()
    s.ask('abc', on)
    await vi.advanceTimersByTimeAsync(400)
    s.ask('ABC', on)
    expect(read).toHaveBeenCalledTimes(1)
    expect(states.at(-1)?.status).toBe('done')
    await vi.advanceTimersByTimeAsync(61_000)
    s.ask('abc', on)
    await vi.advanceTimersByTimeAsync(400)
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('says why a read failed', async () => {
    const states: SearchState[] = []
    const s = new StoreSearch(() => Promise.reject(new Error('refused')), (e) => (e as Error).message)
    s.ask('abc', (st) => states.push(st))
    await vi.advanceTimersByTimeAsync(400)
    expect(states.at(-1)).toEqual({ status: 'failed', reason: 'refused' })
  })
})

describe('Remembered', () => {
  it('keeps a value a minute', () => {
    vi.useFakeTimers()
    const r = new Remembered<string[]>()
    r.set(['a'])
    expect(r.get()).toEqual(['a'])
    vi.advanceTimersByTime(61_000)
    expect(r.get()).toBeNull()
    vi.useRealTimers()
  })
})

describe('a variable below one with several values', () => {
  it('has its parentheses inside a matcher left alone, a function around it not', () => {
    expect(callsOutsideStrings('kube_pod_info{namespace=~"(a|b)"}')).toBe(false)
    expect(callsOutsideStrings('kube_pod_info{a="x)",b=\'(\'}')).toBe(false)
    expect(callsOutsideStrings('sum(up)')).toBe(true)
    expect(callsOutsideStrings('up{a="\\")"}')).toBe(false)
  })
  it('is searched through its selector, the several values kept in it', () => {
    expect(searchSelector('pod', 'kube_pod_info{namespace=~"(a|b)"}', ['web'])).toBe('kube_pod_info{namespace=~"(a|b)",pod=~"(?i).*web.*"}')
    expect(searchSelector('pod', 'sum(kube_pod_info{namespace=~"(a|b)"})', ['web'])).toBeNull()
  })
})

describe('metrics(<pattern>) variables', () => {
  afterEach(() => vi.restoreAllMocks())
  it('keep their own pattern for what the search finds', async () => {
    vi.spyOn(queryApi, 'metrics').mockResolvedValue({ available: true, metrics: ['node_cpu_seconds_total', 'container_cpu_usage', 'node_memory_bytes'] })
    const out = await searchVariableStore({ fn: 'metrics', expr: 'node_', cluster: 'c1', sort: 0, extras: {} }, 'cpu', { fromMs: 0, toMs: 60_000 }, new AbortController().signal)
    expect(out.values).toEqual(['node_cpu_seconds_total'])
  })
})

describe('what is remembered for one key', () => {
  it('is not shown for another key, and the old one is let go', () => {
    const dropped: number[] = []
    let n = 0
    const k = new KeyedMemory(() => ++n, (old) => dropped.push(old))
    expect(k.for('ns=a')).toBe(1)
    expect(k.for('ns=a')).toBe(1)
    expect(k.for('ns=b')).toBe(2)
    expect(dropped).toEqual([1])
    expect(k.peek()).toBe(2)
  })
  it('keeps a search\'s answers for its key only', async () => {
    vi.useFakeTimers()
    const read = vi.fn((_t: string, _s: AbortSignal): Promise<SearchRead> => Promise.resolve({ values: ['x'], truncated: false }))
    const k = new KeyedMemory(() => new StoreSearch(read, String), (old) => old.cancel())
    const on = () => {}
    k.for('a').ask('web', on)
    await vi.advanceTimersByTimeAsync(400)
    k.for('a').ask('web', on)
    expect(read).toHaveBeenCalledTimes(1)
    k.for('b').ask('web', on)
    await vi.advanceTimersByTimeAsync(400)
    expect(read).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})

describe('what a finished search says', () => {
  it('tells nothing found from everything found already listed', () => {
    expect(foundSays({ values: [], truncated: false }, new Set())).toBe('none')
    expect(foundSays({ values: ['a', 'b'], truncated: false }, new Set(['a', 'b']))).toBe('listed')
    expect(foundSays({ values: ['a', 'c'], truncated: false }, new Set(['a']))).toBe('new')
  })
})
