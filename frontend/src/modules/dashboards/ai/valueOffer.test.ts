import { describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ labels: vi.fn(), logLabels: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, traceApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import '../strings'
import { completionSource } from '../explore/source'
import { emptyValuesWhy, offerValues } from './valueOffer'

const values: Record<string, string[]> = { app: ['harbor-api', 'kelp', 'quillfish-web'], namespace: ['reef'] }
const store = (over: { truncated?: boolean; failed?: string } = {}) => ({
  suggest: async (c: { label?: string; prefix: string }) => ({
    items: (values[c.label!] ?? []).filter((v) => v.includes(c.prefix)).map((v) => ({ kind: 'value' as const, label: v, insert: v })), ...over,
  }),
})

describe('the values offered for a filter the store does not have', () => {
  it('names the filter and puts the nearest values in its place', async () => {
    const expr = 'sum(rate(x_total{namespace="reef",app="quillfish"}[5m]))'
    const [offer] = await offerValues(store(), 'A', expr)
    expect([offer.label, offer.value, offer.was]).toEqual(['app', 'quillfish', expr])
    expect(offer.choices[0]).toEqual({ name: 'quillfish-web', expr: expr.replace('"quillfish"', '"quillfish-web"') })
  })
  it('offers nothing for values the store has, a variable, a negation, or a list that was not whole', async () => {
    expect(await offerValues(store(), 'A', 'up{namespace="reef",app="kelp"}')).toEqual([])
    expect(await offerValues(store(), 'A', 'up{app="$app",namespace!="nowhere",pod=~"a.*"}')).toEqual([])
    expect(await offerValues(store({ truncated: true }), 'A', 'up{app="nowhere"}')).toEqual([])
    expect(await offerValues(store({ failed: 'x' }), 'A', 'up{app="nowhere"}')).toEqual([])
  })

  it('swaps every place of the filter, and reads each metric\'s own values', async () => {
    const ratio = 'sum(rate(x_total{app="reef",code="a"}[5m])) / sum(rate(x_total{app="reef"}[5m]))'
    const own = { suggest: async (c: { label?: string; prefix: string; metric?: string }) => ({
      items: ({ app: ['reef-web'], code: ['a'], job: c.metric === 'requests_total' ? ['kelp'] : ['reef'] }[c.label!] ?? [])
        .filter((v) => v.includes(c.prefix)).map((v) => ({ kind: 'value' as const, label: v, insert: v })),
    }) }
    const [offer] = await offerValues(own, 'A', ratio)
    expect(offer.choices[0].expr).toBe(ratio.replaceAll('"reef"', '"reef-web"'))
    expect(await offerValues(own, 'A', 'errors_total{job="reef"} / requests_total{job="kelp"}')).toEqual([])
    // one written another way would be left behind
    expect(await offerValues(own, 'A', 'x_total{app="reef"} / x_total{app=~"reef|kelp"}')).toEqual([])
    expect(await offerValues(own, 'A', 'x_total{app="reef"} / x_total{app!="reef"}')).toEqual([])
    expect(await offerValues(own, 'A', 'x_total{app="reef"} / x_total{app!~"reef"}')).toEqual([])
  })

  it('says nothing over a list the server cut, as the console\'s own reader gets it', async () => {
    const values = Array.from({ length: 200 }, (_, n) => `aa-${n}`)
    api.labels.mockResolvedValue({ available: true, values, truncated: true })
    api.logLabels.mockResolvedValue({ values, truncated: true })
    for (const [store, expr] of [['prometheus', 'up{pod="zz-real"}'], ['loki', '{pod="zz-real"}']] as const) {
      const now = Date.now()
      const source = completionSource({ store, cluster: 'c', fromMs: now - 3_600_000, toMs: now, read: (_key, read) => read() })
      expect(await offerValues(source, 'A', expr)).toEqual([])
    }
    api.labels.mockResolvedValue({ available: true, values: ['aa-1'] })
    const now = Date.now()
    const whole = completionSource({ store: 'prometheus', cluster: 'c', fromMs: now - 3_600_000, toMs: now, read: (_key, read) => read() })
    expect(await offerValues(whole, 'A', 'up{pod="zz-real"}')).toHaveLength(1)
  })
})

describe('what a fix of an empty query is told of its filter values', () => {
  const of = (held: Record<string, string[]>) => ({
    suggest: async (c: { label?: string; prefix: string }) => ({ items: (held[c.label!] ?? []).filter((v) => v.includes(c.prefix)).map((v) => ({ kind: 'value' as const, label: v, insert: v })) }),
  })
  it.each([
    ['code', '500', ['200', '404'], 'up{code="500"}'],
    ['application', '결제', ['주문-api', '결제-api'], '{application="결제"} |= "x"'],
  ])('says only that %s=%s was not seen, with no value of the store', async (label, value, held, expr) => {
    const said = await emptyValuesWhy(of({ [label]: held }), expr)
    expect(said).toBe(`${label}="${value}" is not among the values of ${label} in the time range shown. It may be right and have had no data yet.`)
    for (const v of held) expect(said).not.toContain(v)
  })
  it.each([
    ['code', '500', 'up{code="500"}', 30, 'the last 7 days of the time range shown'],
    ['pod', 'web-old', 'up{pod="web-old"}', 8, 'the last 7 days of the time range shown'],
    ['code', '500', 'up{code="500"}', 7, 'the time range shown'],
  ])('names the days the values were read of: %s=%s over %s', async (label, value, expr, days, read) => {
    let tick = 1_700_000_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => tick++)
    const now = Date.now()
    api.labels.mockResolvedValue({ available: true, values: ['other'] })
    const source = completionSource({ store: 'prometheus', cluster: 'c', fromMs: now - days * 86_400_000, toMs: now, read: (_key, run) => run() })
    expect(await emptyValuesWhy(source, expr)).toBe(`${label}="${value}" is not among the values of ${label} in ${read}. It may be right and have had no data yet.`)
    clock.mockRestore()
  })
  it('says nothing for a value that is there, or one too long to say whole', async () => {
    expect(await emptyValuesWhy(of({ app: ['kelp'] }), 'up{app="kelp"}')).toBe('')
    expect(await emptyValuesWhy(of({ app: ['kelp'] }), `up{app="${'x'.repeat(300)}"}`)).toBe('')
  })
  it('waits no more than a few seconds for a store that does not answer', async () => {
    vi.useFakeTimers()
    try {
      let said: string | undefined
      void emptyValuesWhy({ suggest: () => new Promise<never>(() => {}) }, 'up{app="kelp"}').then((s) => { said = s })
      await vi.advanceTimersByTimeAsync(3000)
      expect(said).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })
})
