import { describe, expect, it } from 'vitest'

import { panelRequests, type PanelContext } from './queries'
import { ALL, type ScopeVariable } from './variables'
import type { Panel } from './model'

// A logs panel's LogQL query takes a variable as Grafana's Loki data source writes it (interpolateQueryExpr): one value
// of a variable neither multi nor includeAll as it is, several values or All without a custom all value each escaped
// for a regex and joined with |, so `{namespace=~"$namespace"}` with web and api picked reads the lines of each and of
// no other (the default format, glob, sent the regex {web,api}, which matches that text only). A PromQL query keeps the
// Prometheus data source's (web|api).

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000

const logs = (expr: string): Panel => ({ kind: 'logs', title: 'Errors', queries: [{ refId: 'A', store: 'loki', expr }] })
const errors = logs('{namespace=~"$namespace"} |= "error"')

const namespace = (value: string[], over: Partial<ScopeVariable> = {}): ScopeVariable => ({
  name: 'namespace', kind: 'query', multi: true, includeAll: true, value, text: value, options: ['web', 'api', 'shop'], ...over,
})

const ctx = (v: ScopeVariable): PanelContext => ({
  cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, dashboard: 'd-7f3a', scope: { variables: [v], fromMs: FROM, toMs: TO },
})

const sent = (panel: Panel, v: ScopeVariable) => {
  const [r] = panelRequests(panel, ctx(v))
  return (r as { expr: string }).expr
}

// the regex of the namespace matcher as LogQL reads its string (a Go string: \\ is one backslash)
function matcherRegex(expr: string): string {
  const m = /namespace=~"((?:[^"\\]|\\.)*)"/.exec(expr)
  if (!m) throw new Error(`no namespace matcher in ${expr}`)
  return JSON.parse(`"${m[1]}"`) as string
}
// a label matcher's regex is anchored at both ends (Prometheus's and Loki's matchers); RE2 and JavaScript read these alike
const matches = (re: string, value: string) => new RegExp(`^(?:${re})$`).test(value)

describe('a logs panel with a multi-value or All variable', () => {
  it('reads the lines of each value picked and of no other', () => {
    const [r] = panelRequests(errors, ctx(namespace(['web', 'api'])))
    expect(r.kind).toBe('logs')
    const re = matcherRegex((r as { expr: string }).expr)
    expect([matches(re, 'web'), matches(re, 'api'), matches(re, 'shop')]).toEqual([true, true, false])
    expect((r as { expr: string }).expr).toBe('{namespace=~"web|api"} |= "error"')
  })

  it('reads the lines of every option for All without a custom all value', () => {
    const re = matcherRegex(sent(errors, namespace([ALL])))
    expect(['web', 'api', 'shop'].map((v) => matches(re, v))).toEqual([true, true, true])
  })

  it('writes All with a custom all value as it is', () => {
    expect(sent(errors, namespace([ALL], { allValue: '.+' }))).toBe('{namespace=~".+"} |= "error"')
  })

  it('writes one value of a variable that is neither multi nor includeAll as it is', () => {
    expect(sent(logs('{namespace="$namespace"} |= "error"'), namespace(['web'], { multi: false, includeAll: false }))).toBe('{namespace="web"} |= "error"')
    // one value of a multi variable is escaped for a regex as several are
    expect(sent(errors, namespace(['a.b'], { options: ['a.b'] }))).toBe('{namespace=~"a\\\\.b"} |= "error"')
  })

  it('escapes the regex characters of each value, so each matches itself only', () => {
    const v = namespace(['a.b', 'c+d', 'e|f', '(g)'], { options: ['a.b', 'c+d', 'e|f', '(g)', 'aXb'] })
    const re = matcherRegex(sent(errors, v))
    expect(['a.b', 'c+d', 'e|f', '(g)'].map((x) => matches(re, x))).toEqual([true, true, true, true])
    expect(['aXb', 'e', 'f', 'g', 'cd'].map((x) => matches(re, x))).toEqual([false, false, false, false, false])
  })

  it('joins the values the same way in a line filter', () => {
    expect(sent(logs('{app="shop"} |~ "$namespace"'), namespace(['web', 'api']))).toBe('{app="shop"} |~ "web|api"')
  })
})

describe('a PromQL panel with the same variable', () => {
  it('keeps the Prometheus data source\'s (a|b)', () => {
    const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up{namespace=~"$namespace"}' }] }
    expect(sent(panel, namespace(['web', 'api']))).toBe('up{namespace=~"(web|api)"}')
    expect(sent(panel, namespace([ALL]))).toBe('up{namespace=~"(web|api|shop)"}')
  })
})
