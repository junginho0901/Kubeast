import { beforeEach, describe, expect, it, vi } from 'vitest'

const range = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ queryApi: { range } }))

import { runBacktest, summarize } from './backtest'
import { alertName, inputOf, noDataBlock, noDataExpr, noDataName, problems, ruleYaml, type RuleInput } from './ruleDraft'

const base = (patch: Partial<RuleInput> = {}): RuleInput => ({ ...inputOf({ expr: 'sum(rate(http_requests_total[5m]))', title: 'API request rate', from: 'panel' }), threshold: 100, ...patch })

describe('the no-data rule beside the alert', () => {
  it('writes nothing more while it is off', () => {
    expect(ruleYaml(base())).not.toContain('NoData')
    expect(base().noData).toBe(false)
  })

  it('adds one rule to the same group: <alert>NoData, absent() of the panel query, the same for and severity, a no-data summary', () => {
    const y = ruleYaml(base({ noData: true, severity: 'critical', forSeconds: 600 }))
    expect(y.match(/- alert: /g)).toHaveLength(2)
    expect(y).toContain('        - alert: KubeastAPIRequestRateNoData\n          expr: |-\n            absent(sum(rate(http_requests_total[5m])))\n          for: 10m\n          labels:\n            severity: critical\n')
    expect(y.split('\n').filter((l) => l.includes('summary:')).pop()).toBe('            summary: "API request rate: no data"')
    expect(y.indexOf('- alert: KubeastAPIRequestRate\n')).toBeLessThan(y.indexOf('NoData'))
    expect(y.split('\n').filter((l) => l.startsWith('    - name:'))).toHaveLength(1)
  })

  it('lays a query of several lines inside absent() and leaves out a wait of none', () => {
    expect(noDataExpr('sum(a)\n/\nsum(b)')).toBe('absent(\n  sum(a)\n  /\n  sum(b)\n)')
    expect(ruleYaml(base({ noData: true, forSeconds: 0 })).split('for:').length).toBe(1)
  })

  it('keeps both names within 64 characters', () => {
    const alert = alertName('x'.repeat(200), 'x')
    expect(alert).toHaveLength(64)
    expect(noDataName(alert)).toHaveLength(64)
    expect(noDataName(alert).endsWith('NoData')).toBe(true)
    expect(noDataName('KubeastA')).toBe('KubeastANoData')
  })

  it('cannot be on for a query with a comparison that has no bool, or with absent', () => {
    expect(noDataBlock('up == 0')).toBe('comparison')
    expect(noDataBlock('sum(x) > 5')).toBe('comparison')
    expect(noDataBlock('sum(x > 5)')).toBe('comparison')
    expect(noDataBlock('a != b')).toBe('comparison')
    expect(noDataBlock('absent(up)')).toBe('absent')
    expect(noDataBlock('absent_over_time(up[5m])')).toBe('absent')
    expect(noDataBlock('up == bool 0')).toBeNull()
    expect(problems(base({ expr: 'up == 0', noData: true }))).toContainEqual({ field: 'noData', code: 'comparison' })
    expect(ruleYaml(base({ expr: 'up == 0', noData: true }))).toBe('')
    expect(ruleYaml(base({ expr: 'up == 0' }))).not.toBe('')
  })

  it('passes over strings, matchers, ranges and comments when it looks for a comparison', () => {
    expect(noDataBlock('sum(rate(x{job!="a>b",env=~"p.*"}[5m]))')).toBeNull()
    expect(noDataBlock('sum(x) # up > 1\n')).toBeNull()
    expect(noDataBlock('sum(x{a="absent("})')).toBeNull()
    expect(noDataBlock('sum(x) / sum(y) * 100')).toBeNull()
  })
})

describe('what the past try says of no data', () => {
  it('keeps the condition on the points it reads, and takes the gap from the answer to absent() of the query', () => {
    const points = [0, 60, 120, 180, 240, 300].map((t) => ({ t, v: t < 180 ? 1 : 200 }))
    const gone = [{ metric: {}, points: [{ t: 600, v: 1 }, { t: 660, v: 1 }] }]
    const r = summarize([{ points }], { rangeSeconds: 3600, stepSeconds: 60, forSeconds: 120, more: 0, ms: 1, condition: { op: '>', threshold: 100 }, absent: gone })
    expect(r.fired).toBe(1)
    expect(r.episodes.map((e) => [e.from, e.to])).toEqual([[180, 300]])
    expect(r.noData).toEqual({ seconds: 120, fired: 0 })
  })
  it('leaves noData out of a try with no absent() answer, as before', () => {
    expect(summarize([], { rangeSeconds: 3600, stepSeconds: 60, forSeconds: 0, more: 0, ms: 1 }).noData).toBeUndefined()
  })
})

describe('the one read of a try', () => {
  beforeEach(() => range.mockReset())
  const answer = { available: true, results: [{ metric: {}, points: [{ t: 3000, v: 500 }] }], more: 0 }
  it('asks the alert condition once when the rule is off; with the no-data rule on, the plain query and absent() of it, one read each', async () => {
    range.mockResolvedValue(answer)
    await runBacktest(base(), { cluster: 'c', rangeSeconds: 3600, now: 3_600_000 })
    expect(range).toHaveBeenCalledTimes(1)
    expect(range.mock.calls[0][1]).toBe('(sum(rate(http_requests_total[5m]))) > 100')
    range.mockClear()
    const got = await runBacktest(base({ noData: true, forSeconds: 0 }), { cluster: 'c', rangeSeconds: 3600, now: 3_600_000 })
    expect(range).toHaveBeenCalledTimes(2)
    expect(range.mock.calls[0][1]).toBe('sum(rate(http_requests_total[5m]))')
    expect(range.mock.calls[1][1]).toBe('absent(sum(rate(http_requests_total[5m])))')
    expect(got.kind === 'ok' && got.result.fired).toBe(1)
    // the mock answers the same points to both reads: those are the steps absent() held
    expect(got.kind === 'ok' && got.result.noData?.seconds).toBeGreaterThan(0)
  })
  it('reads nothing for a query that cannot have the rule', async () => {
    range.mockResolvedValue(answer)
    expect(await runBacktest(base({ expr: 'up == 0', noData: true }), { cluster: 'c', rangeSeconds: 3600, now: 1 })).toEqual({ kind: 'invalid' })
    expect(range).not.toHaveBeenCalled()
  })
})
