import { describe, expect, it } from 'vitest'

import { exactInterval } from './interval'
import { queryReads } from './edit/panel/auto'
import { panelRequests, type PanelContext } from './queries'
import type { Panel, Query } from './model'

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const ctx = (hours: number, widthPx: number): PanelContext => ({ cluster: 'c', fromMs: NOW - hours * 3_600_000, toMs: NOW, widthPx, scope: { variables: [], fromMs: NOW - hours * 3_600_000, toMs: NOW } as never, logStore: 'loki' })
const panel = (queries: Query[], kind = 'stat') => ({ kind, queries }) as unknown as Panel
const read = (p: Panel, hours: number, width: number) => panelRequests(p, ctx(hours, width))[0] as { expr: string; step: number }
const prom = panel([{ refId: 'A', expr: 'sum(increase(x[$__interval]))' } as Query])

describe('the window a query is written with is the step it runs at', () => {
  it('writes 90 s as 90s: 21600 s over 299 px is 73 s, taken up to the 90 s step', () => {
    expect(read(prom, 6, 300)).toMatchObject({ expr: 'sum(increase(x[90s]))', step: 90 })
    expect(exactInterval(90_000_000_000n)).toBe('90s')
    expect(exactInterval(3_600_000_000_000n)).toBe('1h')
  })

  it('holds for every width and range, for PromQL and LogQL alike', () => {
    const logs = panel([{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({a="b"}[$__interval]))' } as Query])
    const seconds = (text: string) => {
      const m = /\[(\d+)(ms|s|m|h|d|y)\]/.exec(text)!
      return Number(m[1]) * ({ ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, y: 31536000 } as Record<string, number>)[m[2]]
    }
    for (const hours of [1, 3, 6, 12, 24, 168, 720]) {
      for (const width of [100, 193, 241, 300, 360, 481, 720, 800]) {
        for (const p of [prom, logs]) {
          const r = read(p, hours, width)
          expect(seconds(r.expr), `${hours}h ${width}px`).toBe(r.step)
        }
      }
    }
  })

  it('never writes a rate window shorter than a raised step', () => {
    const rate = panel([{ refId: 'A', expr: 'rate(x[$__rate_interval])' } as Query])
    const r = read(rate, 6, 300)
    expect(r.expr).toBe('rate(x[1m45s])')
    expect(r.step).toBe(90)
  })

  it('reads a smallest interval written ">1m" as 1m', () => {
    const p = { ...panel([{ refId: 'A', expr: 'up' } as Query], 'timeseries'), ext: { interval: '>1m' } } as Panel
    expect(read(p, 1, 800).step).toBe(60)
    expect(queryReads(p, 3_600_000, 800)?.interval).toBe('1m')
  })

  it('writes a Min step of 90s or 450s as it is, in PromQL too', () => {
    for (const [minStep, seconds, hours] of [['90s', 90, 1], ['450s', 450, 6]] as const) {
      const p = { ...panel([{ refId: 'A', expr: 'increase(x[$__interval])' } as Query], 'timeseries'), ext: { interval: minStep } } as Panel
      expect(read(p, hours, 800)).toMatchObject({ expr: `increase(x[${exactInterval(BigInt(seconds) * 1_000_000_000n)}])`, step: seconds })
      expect(queryReads(p, hours * 3_600_000, 800)?.interval).toBe(exactInterval(BigInt(seconds) * 1_000_000_000n))
    }
  })

  it('writes $__auto, and a TraceQL and a LogsQL query, with the step that is sent', () => {
    const auto = panel([{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({a="b"}[$__auto]))' } as Query])
    expect(read(auto, 6, 300)).toMatchObject({ expr: 'sum(count_over_time({a="b"}[90s]))', step: 90 })
    const trace = { ...panel([{ refId: 'A', store: 'tempo', expr: '{} | count_over_time() by (span.a) | $__interval' } as Query], 'timeseries'), ext: { interval: '90s' } } as Panel
    const sent = panelRequests(trace, { ...ctx(1, 800), traceStore: 'tempo' })[0] as { expr: string; step: number; kind: string }
    expect(sent).toMatchObject({ kind: 'traceMetric', step: 90 })
    expect(sent.expr).toContain('| 90s')
    const vl = panelRequests(panel([{ refId: 'A', store: 'victorialogs', expr: '* | stats by (_time:$__interval) count()' } as Query]), { ...ctx(6, 300), logStore: 'victorialogs' })[0] as { expr: string; step: number }
    expect(vl.expr).toContain(`_time:${exactInterval(BigInt(vl.step) * 1_000_000_000n)}`)
  })

  it('shows the same interval in the editor', () => {
    expect(queryReads(prom, 6 * 3_600_000, 300)?.interval).toBe('90s')
  })
})
