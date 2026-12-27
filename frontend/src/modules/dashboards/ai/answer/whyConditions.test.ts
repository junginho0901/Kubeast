import { describe, expect, it } from 'vitest'

import { parserFor } from './tree'
import { WHY_READS, whyLogs, whyMetric, whyTraces, type ConditionWhy } from './whyConditions'

// ---- a small store: series are label maps, a selector keeps those its matchers keep ----

type Series = Record<string, string>
const SERIES: Series[] = [{ __name__: 'x_total', app: 'shop-api', code: '200' }, { __name__: 'x_total', app: 'cart', code: '500' }]

function kept(series: Series[], selector: string): Series[] {
  const name = /^([A-Za-z_:]\w*)/.exec(selector)?.[1]
  const matchers = [...selector.matchAll(/(\w+)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"/g)]
  return series.filter((s) => (!name || s.__name__ === name) && matchers.every(([, k, op, v]) => {
    const has = s[k] ?? ''
    const hit = op.includes('~') ? new RegExp(`^(?:${v})$`).test(has) : has === v
    return op.startsWith('!') ? !hit : hit
  }))
}

/** `empty` answers for the steps: a query is empty when its selector keeps nothing or it holds one of `drops`. */
function metricStore(series = SERIES, drops: string[] = []) {
  const reads: string[] = []
  return {
    reads,
    labels: async (label: string, selector: string) => {
      reads.push(`labels ${label} ${selector}`)
      return { available: true, values: [...new Set(kept(series, selector).map((s) => s[label]).filter((v) => v !== undefined))] }
    },
    empty: async (query: string) => {
      reads.push(`instant ${query}`)
      const selector = /x_total(\{[^}]*\})?|nothing/.exec(query)?.[0] ?? ''
      return drops.some((d) => query.includes(d)) || kept(series, selector).length === 0
    },
  }
}
const metric = async (query: string, store = metricStore()) => whyMetric(query, await parserFor('prometheus'), store)

describe('why a PromQL query is empty', () => {
  it('names the first condition with no value, the values there are, and the query with that place changed', async () => {
    const out = await metric('sum(rate(x_total{app="shop", code="500"}[5m]))')
    expect(out).toMatchObject({ kind: 'noValue', condition: 'app="shop"', label: 'app', values: ['shop-api', 'cart'] })
    expect(out.kind === 'noValue' && out.fixes[0]).toEqual({ value: 'shop-api', query: 'sum(rate(x_total{app="shop-api", code="500"}[5m]))' })
  })

  it('names the second condition when the first is fine', async () => {
    expect(await metric('x_total{app="cart", code="404"}')).toMatchObject({ kind: 'noValue', condition: 'code="404"' })
  })

  it('says the conditions match only apart', async () => {
    expect(await metric('x_total{app="cart", code="200"}')).toEqual({ kind: 'together' })
  })

  it('names the step that leaves nothing when the conditions match', async () => {
    expect(await metric('sum(rate(x_total{app="cart"}[5m])) > 0.5', metricStore(SERIES, ['> 0.5']))).toEqual({ kind: 'step', step: '> 0.5' })
    expect(await metric('sum(rate(x_total{app="cart"}[5m]))', metricStore(SERIES, ['rate(']))).toEqual({ kind: 'step', step: 'rate(x_total{app="cart"}[5m])' })
  })

  it('reads the range vector under a range function, not the selector alone', async () => {
    const store = metricStore()
    await metric('rate(x_total[1h])', store)
    expect(store.reads[0]).toBe('instant count(present_over_time(x_total[1h]))')
  })

  it('claims nothing when every step gives series', async () => {
    expect(await metric('sum(x_total{app="cart"})')).toEqual({ kind: 'match' })
  })

  it('says a metric with no series', async () => {
    expect(await metric('sum(nothing)')).toEqual({ kind: 'noSeries', selector: 'nothing' })
  })

  it('does not blame one side of `or`, nor anything under absent()', async () => {
    const store = metricStore()
    expect(await metric('x_total{app="no"} or x_total{app="none"}', store)).toEqual({ kind: 'unknown' })
    expect(await metric('absent(x_total{app="cart"})', store)).toEqual({ kind: 'unknown' })
    expect(store.reads).toEqual([])
  })

  it('writes quotes and a regex back escaped', async () => {
    const series = [{ __name__: 'x_total', app: 'a"b.c' }]
    const out = await metric('x_total{app=~"zz.*"}', metricStore(series))
    expect(out.kind === 'noValue' && out.fixes[0].query).toBe('x_total{app=~"a\\"b\\\\.c"}')
    const plain = await metric("x_total{app='q\"'}", metricStore(series))
    expect(plain.kind === 'noValue' && plain.fixes[0].query).toBe('x_total{app="a\\"b.c"}')
  })

  it('stops at the cap and says so', async () => {
    const query = Array.from({ length: 12 }, (_, i) => `x_total{app="cart", n="${i}"}`).join(' + ')
    const series = [{ __name__: 'x_total', app: 'cart', ...{ n: '0' } }, ...Array.from({ length: 11 }, (_, i) => ({ __name__: 'x_total', app: 'cart', n: String(i + 1) }))]
    const store = metricStore(series)
    expect(await metric(query, store)).toEqual({ kind: 'limit' })
    expect(store.reads).toHaveLength(WHY_READS.prometheus)
  })

  it('throws when a read fails, and blames nothing when the store does not say', async () => {
    const parser = await parserFor('prometheus')
    await expect(whyMetric('x_total{app="a"}', parser, { labels: async () => { throw new Error('403') }, empty: async () => true })).rejects.toThrow('403')
    expect(await whyMetric('x_total{app="a"}', parser, { labels: async () => ({ available: false }), empty: async () => null })).toEqual({ kind: 'unknown' })
  })
})

// ---- logs ----

function logStore(lines: string[], values: Record<string, string[]>, truncated = false) {
  const reads: string[] = []
  return {
    reads,
    line: async (query: string) => {
      reads.push(`line ${query}`)
      return lines.includes(query)
    },
    values: async (label: string) => {
      reads.push(`values ${label}`)
      return { available: true, values: values[label] ?? [], truncated }
    },
  }
}
const logs = async (store: 'loki' | 'victorialogs', query: string, s: ReturnType<typeof logStore>, drew = false): Promise<ConditionWhy> =>
  whyLogs(store, query, drew, await parserFor('loki'), s)
const APPS = { app: ['shop-api', 'cart'], ns: ['shop', 'ops'] }

describe('why a LogQL query is empty', () => {
  it('blames the line filters when the stream selector has lines', async () => {
    const s = logStore(['{app="cart"}'], APPS)
    expect(await logs('loki', '{app="cart"} |= "boom" | json | status >= 500', s)).toEqual({ kind: 'filters', filters: ['|= "boom"', 'status >= 500'] })
    expect(s.reads).toEqual(['line {app="cart"}'])
  })

  it('names the first and the second stream condition with no value', async () => {
    expect(await logs('loki', '{app="shop", ns="ops"}', logStore([], APPS))).toMatchObject({ kind: 'noValue', condition: 'app="shop"', values: ['shop-api', 'cart'] })
    const second = await logs('loki', 'sum(count_over_time({app="cart", ns="nope"}[5m]))', logStore([], APPS), true)
    expect(second).toMatchObject({ kind: 'noValue', condition: 'ns="nope"' })
    expect(second.kind === 'noValue' && second.fixes[0].query).toBe('sum(count_over_time({app="cart", ns="shop"}[5m]))')
  })

  it('says the conditions match only apart', async () => {
    expect(await logs('loki', '{app="cart", ns="ops"}', logStore([], APPS))).toEqual({ kind: 'together' })
  })

  it('blames no filter when the metric query has lines: its calculation left nothing', async () => {
    const s = logStore(['{app="cart"} |= "x"'], APPS)
    expect(await logs('loki', 'sum(rate({app="cart"} |= "x" [5m])) > 100', s, true)).toEqual({ kind: 'match' })
    expect(s.reads).toEqual(['line {app="cart"} |= "x"'])
  })

  it('judges nothing from an empty or cut list of values', async () => {
    expect(await logs('loki', '{pod="a"}', logStore([], APPS))).toEqual({ kind: 'unknown' })
    expect(await logs('loki', '{app="nope"}', logStore([], APPS, true))).toEqual({ kind: 'unknown' })
  })

  it('reads at most five times', async () => {
    const s = logStore([], Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`l${i}`, ['v']])))
    const query = `{${Array.from({ length: 9 }, (_, i) => `l${i}="v"`).join(', ')}} |= "x"`
    expect(await logs('loki', query, s, true)).toEqual({ kind: 'limit' })
    expect(s.reads).toHaveLength(WHY_READS.logs)
  })
})

describe('why a LogsQL query is empty', () => {
  it('blames the words when the fields alone have lines', async () => {
    expect(await logs('victorialogs', 'app:=cart "timed out" NOT debug', logStore(['app:=cart'], APPS))).toEqual({ kind: 'filters', filters: ['"timed out"', 'NOT debug'] })
  })

  it('names the first and the second field with no value, and offers no rewrite', async () => {
    expect(await logs('victorialogs', '{app="shop"} ns:=ops', logStore([], APPS))).toMatchObject({ kind: 'noValue', condition: 'app="shop"', fixes: [] })
    expect(await logs('victorialogs', '{app="cart"} ns:=nope', logStore([], APPS))).toMatchObject({ kind: 'noValue', condition: 'ns:=nope' })
  })

  it('takes `field:word` as a word in the value, not the whole of it', async () => {
    expect(await logs('victorialogs', 'app:shop', logStore([], APPS))).toEqual({ kind: 'noLines' })
    expect(await logs('victorialogs', 'app:zzz', logStore([], APPS))).toMatchObject({ kind: 'noValue', condition: 'app:zzz' })
  })

  it('says the conditions match only apart', async () => {
    expect(await logs('victorialogs', 'app:=cart ns:=ops', logStore([], APPS))).toEqual({ kind: 'together' })
  })

  it('blames nothing of an `or`, and leaves the calculation to a stats query whose lines are there', async () => {
    const s = logStore(['app:=cart'], APPS)
    expect(await logs('victorialogs', 'error or warn', s)).toEqual({ kind: 'unknown' })
    expect(await logs('victorialogs', 'app:=cart | stats count() as n | filter n:>5', s, true)).not.toMatchObject({ kind: 'noValue' })
  })
})

// ---- traces ----

function finder(found: string[]) {
  const reads: string[] = []
  return { reads, finds: async (q: string) => { reads.push(q); return found.includes(q) } }
}
const traces = async (query: string, f: ReturnType<typeof finder>, drew = false) => whyTraces(query, drew, await parserFor('tempo'), f.finds)
const A = 'resource.service.name = "a"'
const B = 'status = error'

describe('why a TraceQL query is empty', () => {
  it('names the first and the second condition whose removal finds a trace', async () => {
    expect(await traces(`{ ${A} && ${B} }`, finder([`{ ${B} }`]))).toEqual({ kind: 'condition', condition: A })
    expect(await traces(`{ ${A} && ${B} }`, finder([`{ ${A} }`]))).toEqual({ kind: 'condition', condition: B })
  })

  it('claims nothing when no single removal finds one', async () => {
    const f = finder([])
    expect(await traces(`{ ${A} && ${B} }`, f)).toEqual({ kind: 'unknown' })
    expect(f.reads).toEqual([`{ ${B} }`, `{ ${A} }`])
  })

  it('blames what follows when the span set matches', async () => {
    expect(await traces(`{ ${A} } | count() > 3`, finder([`{ ${A} }`]))).toEqual({ kind: 'calculation' })
    expect(await traces(`{ ${A} } | rate()`, finder([`{ ${A} }`]), true)).toEqual({ kind: 'calculation' })
  })

  it('reads at most four times, and not at all for two span sets', async () => {
    const f = finder([])
    expect(await traces('{ a.b = 1 && a.c = 2 && a.d = 3 && a.e = 4 && a.f = 5 }'.replace(/a\./g, 'span.'), f)).toEqual({ kind: 'limit' })
    expect(f.reads).toHaveLength(WHY_READS.traces)
    const two = finder([])
    expect(await traces(`{ ${A} } && { ${B} }`, two)).toEqual({ kind: 'unknown' })
    expect(two.reads).toEqual([])
  })
})

describe('what is not claimed', () => {
  const CADVISOR: Series[] = [{ __name__: 'x_total', pod: 'a', container: 'app' }, { __name__: 'x_total', pod: 'a' }, { __name__: 'x_total', env: 'prod' }]

  it('blames no condition that series without the label pass', async () => {
    for (const query of ['x_total{container=""}', 'x_total{env!="prod"}', 'x_total{container=~"|sidecar"}']) {
      expect(await metric(query, metricStore(CADVISOR)), query).toEqual({ kind: 'match' })
    }
    for (const query of ['{app="shop-api", env!="prod"}', '{env=""}']) {
      expect((await logs('loki', query, logStore([], { ...APPS, env: ['prod'] }))).kind, query).toBe('unknown')
    }
  })

  it('does not judge a regex of a POSIX class, and offers no value for a negative operator', async () => {
    // the store reads the class, so its instant answer has the series
    const reads = metricStore()
    const asked = async (label: string, selector: string) => (selector.includes('[[:') ? { available: true, values: ['x_total'] } : reads.labels(label, selector))
    expect(await metric('x_total{app=~"[[:alpha:]-]+"}', { ...reads, labels: asked, empty: async () => false })).toEqual({ kind: 'match' })
    expect((await logs('loki', '{app=~"[[:digit:]]+"}', logStore([], APPS))).kind).toBe('unknown')
    expect(await metric('x_total{code!~".+"}', metricStore([{ __name__: 'x_total', code: '1' }]))).toMatchObject({ kind: 'noValue', fixes: [] })
  })

  it('sends every instant read counted, and no bare range', async () => {
    const store = metricStore()
    await metric('sum(increase(x_total[30d] offset 1h)) > 1000', store)
    const instants = store.reads.filter((r) => r.startsWith('instant ')).map((r) => r.slice(8))
    expect(instants[0]).toBe('count(present_over_time(x_total[30d] offset 1h))')
    for (const q of instants) expect(q.startsWith('count(')).toBe(true)
  })

  it('reads a subquery whole: its times are not the end of the range', async () => {
    const store = metricStore()
    await metric('max_over_time(x_total[1h:5m] offset 1d) > 1000', store)
    await metric('max_over_time(rate(x_total[5m])[1h:1m]) > 1000', store)
    const instants = store.reads.filter((r) => r.startsWith('instant ')).map((r) => r.slice(8))
    expect(instants).toContain('count(present_over_time(x_total[1h:5m] offset 1d))')
    expect(instants).toContain('count(present_over_time(rate(x_total[5m])[1h:1m]))')
    expect(instants).not.toContain('count(x_total)')
  })

  it('does not say that a regex this browser cannot read matches', async () => {
    expect((await logs('loki', '{app=~"(?i)nope", ns="shop"}', logStore([], APPS))).kind).toBe('unknown')
  })

  it('says no line matches for one judged condition, and together for two even with a filter', async () => {
    expect(await logs('loki', '{app="cart"} |= "x"', logStore([], APPS))).toEqual({ kind: 'noLines' })
    expect(await logs('loki', '{app="cart", ns="ops"} |= "x"', logStore([], APPS))).toEqual({ kind: 'together' })
  })

  it('tells a label no line has from the label names, inside the cap', async () => {
    const s = { ...logStore([], APPS), names: async () => ({ available: true, values: ['app', 'ns'] }) }
    expect(await logs('loki', '{service="a"}', s)).toEqual({ kind: 'noLabel', condition: 'service="a"', label: 'service' })
    const none = { ...logStore([], {}), names: async () => ({ available: true, values: [] }) }
    expect(await logs('loki', '{service="a"}', none)).toEqual({ kind: 'unknown' })
  })

  it('compares the LogsQL message and unjudged fields against the stream', async () => {
    for (const filter of ['_msg:"boom"', 'status:>=500']) {
      expect(await logs('victorialogs', `{app="cart"} ${filter}`, logStore(['{app="cart"}'], APPS))).toEqual({ kind: 'filters', filters: [filter] })
    }
    expect(await logs('victorialogs', '_time:5m offset 1h {app="cart"} boom', logStore(['_time:5m offset 1h {app="cart"}'], APPS))).toEqual({ kind: 'filters', filters: ['boom'] })
  })

  it('judges nothing of a LogsQL filter that follows another pipe', async () => {
    const s = logStore(['{app="cart"}'], APPS)
    expect(await logs('victorialogs', '{app="cart"} | unpack_json | filter status:500', s)).toEqual({ kind: 'unknown' })
    expect(s.reads).toEqual([])
  })
})

describe('a query that names the ends of the range', () => {
  it('is not judged by instant reads with @ start() or @ end(), and is with a fixed time', async () => {
    for (const query of ['x_total @ start()', 'sum(rate(x_total[5m] @ end()))']) {
      const store = metricStore()
      expect(await metric(query, store), query).toEqual({ kind: 'unknown' })
      expect(store.reads).toEqual([])
    }
    expect((await metric('x_total @ 100')).kind).toBe('match')
  })
})

describe('a threshold inside a subquery', () => {
  it('is not said to be a metric with no series', async () => {
    for (const q of ['max_over_time((x_total > 100)[1h:5m])', 'count_over_time((rate(x_total[5m]) > 5)[1h:1m])']) {
      expect(await metric(q, metricStore(SERIES, ['> ']))).toEqual({ kind: 'unknown' })
    }
    // a subquery of one selector still tells that it reads nothing, and a threshold outside one is still the step
    expect(await metric('max_over_time(nothing[1h:5m])')).toEqual({ kind: 'noSeries', selector: 'nothing[1h:5m]' })
    expect(await metric('max_over_time((nothing)[1h:5m])')).toMatchObject({ kind: 'noSeries' })
    expect(await metric('max_over_time(x_total[1h:5m]) > 100', metricStore(SERIES, ['> 100']))).toEqual({ kind: 'step', step: '> 100' })
  })

  it('reads a subquery of two selectors once', async () => {
    const store = metricStore()
    await metric('sum_over_time((x_total / x_total)[1h:1m]) > 5', store)
    expect(new Set(store.reads).size).toBe(store.reads.length)
  })
})

describe('a subquery with a time of its own', () => {
  it('is not said to be a metric with no series', async () => {
    for (const q of ['max_over_time((x_total > 100)[1h:5m] offset 1h)', 'max_over_time((x_total > 100)[1h:5m] @ 1700000000)']) {
      expect(await metric(q, metricStore(SERIES, ['> ']))).toEqual({ kind: 'unknown' })
    }
  })
})

describe('the escapes of a matcher', () => {
  it('are read as the store reads them', async () => {
    const series = [{ __name__: 'x_total', app: 'café' }, { __name__: 'x_total', app: 'a-b' }, { __name__: 'x_total', app: 'ab' }, { __name__: 'x_total', app: 'a\rb' }, { __name__: 'x_total', app: '😀' }]
    for (const written of ['caf\\u00e9', 'caf\\xc3\\xa9', 'a\\x2db', 'a\\055b', '\\141b', 'a\\rb', '\\U0001F600']) {
      const store = { ...metricStore(series), empty: async () => false }
      expect(await metric(`x_total{app="${written}"}`, store), written).toEqual({ kind: 'match' })
    }
  })

  it('leave a matcher alone when they cannot be read', async () => {
    const store = { ...metricStore(), empty: async () => false }
    expect(await metric('x_total{app="\\xff"}', store)).toEqual({ kind: 'match' })
    expect(store.reads).toEqual([])
  })
})

describe('a label the metric lacks', () => {
  it('is said of the condition that needs the label, not one that passes without it', async () => {
    expect(await metric('x_total{zone!="a", zone="b"}')).toEqual({ kind: 'labelMissing', condition: 'zone="b"', label: 'zone' })
  })
})

describe('the reads of two selectors', () => {
  it('asks for the values of a label once', async () => {
    const store = metricStore()
    await metric('sum(rate(x_total{app="cart",code=~"5.."}[5m])) / sum(rate(x_total{app="cart"}[5m]))', store)
    expect(store.reads.filter((r) => r === 'labels app x_total')).toHaveLength(1)
  })
})

describe('a window that reaches before the range', () => {
  const HOUR = 3600
  const withSpan = (store: ReturnType<typeof metricStore>) => {
    const backs: number[] = []
    return { backs, store: { ...store, span: HOUR, labels: (label: string, selector: string, reach?: { window: number; offset: number }) => { backs.push(reach?.window ?? 0); return store.labels(label, selector) } } }
  }

  it('blames no label when the window is longer than the range', async () => {
    for (const q of ['increase(x_total{app="batch"}[24h]) > 5', 'sum_over_time(rate(x_total{app="batch"}[5m])[1d:5m]) > 5', 'max_over_time(increase(x_total{app="batch"}[45m])[45m:1m]) > 5']) {
      const inner = metricStore([{ __name__: 'x_total', app: 'cart' }], ['> 5'])
      inner.empty = async (query: string) => query.includes('> 5')
      const { store } = withSpan(inner)
      expect(await metric(q, store), q).toEqual({ kind: 'step', step: '> 5' })
      expect(inner.reads.filter((r) => r.startsWith('labels'))).toEqual([])
    }
  })

  it('reads the labels as far back as a shorter window reaches', async () => {
    const { store, backs } = withSpan(metricStore())
    await metric('rate(x_total{app="shop"}[5m])', store)
    expect(backs).toEqual([300])
  })

  const lines = (backs: number[]) => ({
    span: HOUR,
    line: async (_: string, _shift: number, back: number) => { backs.push(back); return false },
    values: async (_: string, _shift: number, back: number) => { backs.push(back); return { available: true, values: ['cart'] } },
    names: async () => ({ available: true, values: ['app'] }),
  })

  it('judges no condition of a LogQL count over a longer window', async () => {
    const backs: number[] = []
    expect(await whyLogs('loki', 'count_over_time({app="batch"}[24h]) > 5', true, await parserFor('loki'), lines(backs))).toEqual({ kind: 'unknown' })
  })

  it('reads the lines and values of a LogQL count as far back as its window', async () => {
    const backs: number[] = []
    expect(await whyLogs('loki', 'count_over_time({app="batch"}[5m]) > 5', true, await parserFor('loki'), lines(backs))).toMatchObject({ kind: 'noValue' })
    // the range first: its lines and values, then the 5 minutes before it for each
    expect(backs).toEqual([0, 0, 300, 300])
  })
})

describe('a LogsQL stream filter that is not an AND of conditions', () => {
  const reads = { line: async () => false, values: async () => ({ available: true, values: ['cart', 'pay'] }) }
  it('is not said to match only apart when it holds `or`', async () => {
    expect(await whyLogs('victorialogs', '{app="cart" or app="pay"} boom', false, null, reads)).not.toMatchObject({ kind: 'together' })
    expect(await whyLogs('victorialogs', '{app="web" or app="pay"}', false, null, reads)).toEqual({ kind: 'unknown' })
  })

  it('is not taken as its opposite when it is negated', async () => {
    for (const q of ['!{app="web"} boom', 'not {app="web"} boom']) expect(await whyLogs('victorialogs', q, false, null, reads), q).not.toMatchObject({ kind: 'noValue' })
  })

  it('reads the escapes of a field', async () => {
    expect(await whyLogs('victorialogs', 'app:="caf\\u00e9"', false, null, { ...reads, values: async () => ({ available: true, values: ['café'] }) })).not.toMatchObject({ kind: 'noValue' })
  })
})

describe('what each selector reads', () => {
  const at = () => {
    const store = metricStore()
    const reaches: { window: number; offset: number }[] = []
    return { reaches, store: { ...store, span: 3600, labels: (label: string, selector: string, reach?: { window: number; offset: number }) => { reaches.push(reach!); return store.labels(label, selector) } } }
  }

  it('judges no label of a selector under an offset or `@`', async () => {
    for (const q of ['x_total{app="shop"} offset 1d', 'x_total{app="shop"} @ 1700000000', 'x_total{app="shop"} - x_total{app="shop"} offset 1d', 'x_total{app="shop"} > on () x_total{app="cart"} offset 1w']) {
      const store = at()
      expect((await metric(q, store.store)).kind, q).not.toBe('noValue')
      expect(store.reaches, q).toEqual([])
    }
  })

  it('writes the offset the grammar puts over both sides only where Prometheus reads it', async () => {
    const store = metricStore(SERIES, ['> on ()'])
    store.empty = async (query: string) => { store.reads.push(`instant ${query}`); return query.includes('> on ()') }
    expect(await metric('x_total{app="shop-api"} > on () x_total{app="cart"} offset 1w', store)).toEqual({ kind: 'step', step: '> on () x_total{app="cart"} offset 1w' })
    expect(store.reads).toEqual(['instant count(x_total{app="shop-api"})', 'instant count(x_total{app="cart"} offset 1w)', 'instant count(x_total{app="shop-api"} > on () x_total{app="cart"} offset 1w)'])
  })

  it('reaches the step of two sides under an offset inside the reads of one press', async () => {
    const store = metricStore(SERIES, ['> 100'])
    store.empty = async (query: string) => query.includes('> 100')
    const side = 'sum(x_total{app="cart",code="500"}'
    expect(await metric(`${side}) / ${side} offset 1w) > 100`, { ...store, span: 3600 } as typeof store)).toEqual({ kind: 'step', step: '> 100' })
  })

  it('keeps the verdict of the range when no read is left to look before it', async () => {
    let reads = 0
    const store = {
      span: 3600,
      line: async (q: string) => { reads++; return !q.includes('|=') },
      values: async (label: string) => { reads++; return { available: true, values: label === 'c' ? ['other'] : ['1'] } },
    }
    const q = 'count_over_time({a="1", b="1", c="1"}[5m])'
    expect(await whyLogs('loki', q, true, await parserFor('loki'), { ...store, line: async () => { reads++; return false } })).toMatchObject({ kind: 'noValue', condition: 'c="1"' })
    expect(reads).toBe(WHY_READS.logs)
  })
})

describe('a LogQL query with an offset', () => {
  const reads = { line: async () => false, values: async () => ({ available: true, values: ['cart'] }) }
  it('says with the verdict how much earlier or later it read', async () => {
    const parser = await parserFor('loki')
    expect(await whyLogs('loki', 'count_over_time({app="shop"}[5m] offset 1w)', true, parser, reads)).toMatchObject({ kind: 'noValue', offset: '1w' })
    expect(await whyLogs('loki', 'count_over_time({app="shop"}[5m] offset -1h)', true, parser, reads)).toMatchObject({ kind: 'noValue', offset: '-1h' })
    expect(await whyLogs('loki', 'count_over_time({app="shop"}[5m])', true, parser, reads)).not.toHaveProperty('offset')
  })
})

describe('the step of a query with an offset, by the binding of each operator', () => {
  // empty exactly for the reads named, whatever the series
  const only = (...empty: string[]) => ({ ...metricStore(), empty: async (query: string) => empty.includes(query) })
  const A = 'x_total'
  const B = 'x_total offset 1w'

  it('binds what comes after the offset to its selector as Prometheus does', async () => {
    // ^, then * / %, then + -: each takes `B` before `>` does
    for (const op of ['^', '*', '/', '%', '+', '-']) {
      expect(await metric(`${A} > ${B} ${op} 2`, only(`count(${A} > ${B} ${op} 2)`)), op).toEqual({ kind: 'step', step: `> ${B} ${op} 2` })
    }
    // a comparison binds as `>` does, from the left
    expect(await metric(`${A} > ${B} == 2`, only(`count(${A} > ${B} == 2)`))).toEqual({ kind: 'step', step: '== 2' })
    // `and` and `unless` bind after the comparison
    for (const op of ['and', 'unless']) {
      expect(await metric(`${A} > ${B} ${op} x_total`, only(`count(${A} > ${B} ${op} x_total)`)), op).toEqual({ kind: 'step', step: `${op} x_total` })
      expect(await metric(`${A} > ${B} ${op} x_total`, only(`count(${A} > ${B})`)), op).toEqual({ kind: 'step', step: `> ${B}` })
    }
    // `or` binds last: neither side alone empties the query
    expect(await metric(`${A} > ${B} or x_total`, only(`count(${A} > ${B})`))).toEqual({ kind: 'unknown' })
    expect(await metric(`x_total or ${B} * x_total`, only('count(x_total)'))).toEqual({ kind: 'unknown' })
  })

  it('writes an `@` with the selector it follows', async () => {
    const at = 'x_total @ 1700000000'
    expect(await metric(`${A} > ${at} * 2`, only(`count(${A} > ${at} * 2)`))).toEqual({ kind: 'step', step: `> ${at} * 2` })
    expect(await metric(`${A} - ${at}`, only(`count(${at})`))).toEqual({ kind: 'noSeries', selector: at })
  })
})

describe('a log verdict that says nothing of the reads', () => {
  it('carries no offset', async () => {
    const reads = { line: async () => null, values: async () => ({ available: false }) }
    expect(await whyLogs('loki', 'count_over_time({app="shop"}[5m] offset 1w)', true, await parserFor('loki'), reads)).toEqual({ kind: 'unknown' })
  })
})

describe('where `offset` and `@` stand, however they are written', () => {
  const only = (...empty: string[]) => {
    const reads: string[] = []
    return { ...metricStore(), reads, empty: async (query: string) => { reads.push(query); return empty.includes(query) } }
  }
  const x = 'x_total{app="shop-api"}'

  it.each([
    'offset +1w', 'offset + 1w', 'offset (1w)', 'offset (6d + 1d)', '@ + 1799395200', '# a week ago\n offset 1w', 'offset # a week\n 1w',
    '@ 1799395200 # then\n offset 1h', 'offset-1h', 'offset -(1h)',
  ])('reads the selector with %j, and names the step after it', async (written) => {
    const moved = `${x} ${written}`
    const store = only(`count(${moved} > 5)`)
    expect(await metric(`${moved} > 5`, store)).toEqual({ kind: 'step', step: '> 5' })
    expect(store.reads).toEqual([`count(${moved})`, `count(${moved} > 5)`])
  })

  it('takes nothing out of a metric name that holds the word', async () => {
    const store = only('count(kafka:offset - 5 > 5)')
    expect(await metric('kafka:offset - 5 > 5', store)).toEqual({ kind: 'step', step: '> 5' })
    expect(store.reads).toEqual(['count(kafka:offset)', 'count(kafka:offset - 5)', 'count(kafka:offset - 5 > 5)'])
  })

  it('looks at the longest query a tree is read of in two seconds', async () => {
    const q = Array(4000).fill('x').join('^')
    expect(q).toHaveLength(7999)
    const parser = await parserFor('prometheus')
    const from = performance.now()
    await whyMetric(q, parser, only())
    expect(performance.now() - from).toBeLessThan(2000)
  }, 90_000)
})

describe('a `#` comment is no part of the query', () => {
  const lines = () => {
    const shifts: number[] = []
    return { shifts, line: async (_: string, shift: number) => { shifts.push(shift); return false }, values: async (_: string, shift: number) => { shifts.push(shift); return { available: true, values: ['cart'] } } }
  }
  const count = 'count_over_time({app="shop"}[5m])'

  it.each([
    `${count} # was offset 1w`,
    `# compare with offset 1d\n${count}`,
    'count_over_time({app="shop"} != "# offset 1w" [5m]) # offset 1d [30d]',
    'count_over_time({app="shop"} # [30d]\n [5m])',
  ])('moves no log read for %j', async (q) => {
    const reads = lines()
    const out = await whyLogs('loki', q, true, await parserFor('loki'), { ...reads, span: 3600 })
    expect(out).toMatchObject({ kind: 'noValue', condition: 'app="shop"' })
    expect(out).not.toHaveProperty('offset')
    expect(new Set(reads.shifts)).toEqual(new Set([0]))
  })

  it.each([
    'count_over_time({app="shop"}[5m] offset # c\n 1w)',
    'count_over_time({app="shop"} |= "# offset 1d" [5m] # offset 1d\n offset 1w)',
  ])('reads the offset written in %j', async (q) => {
    const reads = lines()
    expect(await whyLogs('loki', q, true, await parserFor('loki'), reads)).toMatchObject({ kind: 'noValue', offset: '1w' })
    expect(new Set(reads.shifts)).toEqual(new Set([604800]))
  })

  it('claims nothing of a log query whose offset is not read', async () => {
    const reads = lines()
    expect(await whyLogs('loki', 'count_over_time({app="shop"}[5m] offset 1.5h)', true, await parserFor('loki'), reads)).toEqual({ kind: 'unknown' })
    expect(reads.shifts).toEqual([])
  })

  it('reads a matcher with a comment inside it', async () => {
    const out = await whyLogs('loki', '{app="cart", code= # offset 1d\n "404"}', false, await parserFor('loki'), { line: async () => false, values: async (label) => ({ available: true, values: [label === 'app' ? 'cart' : '500'] }) })
    expect(out).toMatchObject({ kind: 'noValue', label: 'code' })
    expect(await metric('x_total{app="cart", code= # c\n "404"}')).toMatchObject({ kind: 'noValue', label: 'code' })
  })

  it.each(['unless', 'or', 'and on ()'])('binds `%s` the same with comments around it', async (op) => {
    const bare = `x_total{app="cart"} ${op} x_total{app="shop"}`
    const noted = `# head\nx_total{app="cart"} # note\n ${op} # more\n x_total{app="shop"}`
    expect((await metric(noted)).kind).toBe((await metric(bare)).kind)
  })

  it('names the step after a comparison and not the comment before it', async () => {
    expect(await metric('x_total{app="cart"} # note\n > 0.5', metricStore(SERIES, ['> 0.5']))).toEqual({ kind: 'step', step: '> 0.5' })
  })

  it('knows `@ start()` and `@ end()` with a comment between', async () => {
    for (const q of ['x_total @ # c\n start() > 5', 'x_total @ # c\n end # d\n () > 5']) {
      const store = metricStore()
      expect(await metric(q, store), q).toEqual({ kind: 'unknown' })
      expect(store.reads).toEqual([])
    }
  })

  it('takes a range window from the brackets and not from a comment before them', async () => {
    const store = metricStore(SERIES, ['increase'])
    await metric('increase(x_total{app="shop"} # [1m]\n [30d])', { ...store, span: 3600 } as typeof store)
    expect(store.reads.filter((r) => r.startsWith('labels'))).toEqual([])
  })
})

describe('a log query that reads at another time, over a window that is not read', () => {
  it('is not judged by lines of now', async () => {
    let reads = 0
    const store = { line: async () => { reads++; return true }, values: async () => ({ available: true, values: ['cart'] }) }
    expect(await whyLogs('loki', 'count_over_time({app="shop"}[1.5m] offset 1w)', true, await parserFor('loki'), store)).toEqual({ kind: 'unknown' })
    expect(reads).toBe(0)
  })
})
