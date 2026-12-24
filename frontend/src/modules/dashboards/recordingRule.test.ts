import { describe, expect, it } from 'vitest'
import { recordingRuleYaml, ruleDraftProblem, ruleName, ruleable } from './recordingRule'

describe('recording rule draft', () => {
  it('names the rule level:metric:operations', () => {
    expect(ruleName('sum by (namespace) (rate(http_requests_total{job="api"}[5m]))')).toBe('namespace:http_requests_total:sum_rate')
    expect(ruleName('histogram_quantile(0.99, sum by (le, job) (rate(req_duration_bucket[5m])))')).toBe('le_job:req_duration_bucket:histogram_quantile_sum_rate')
    expect(ruleName('up')).toBe('all:up:raw')
  })
  it('writes a PrometheusRule holding the expression, even over several lines', () => {
    const y = recordingRuleYaml('sum(rate(a_total[5m]))\n/\nsum(rate(b_total[5m]))')
    expect(y).toContain('kind: PrometheusRule')
    expect(y).toContain('- record: all:a_total:sum_rate_sum_rate')
    expect(y).toContain('          expr: |-\n            sum(rate(a_total[5m]))\n            /\n            sum(rate(b_total[5m]))\n')
  })
  it('drafts only a PromQL query with no variable left', () => {
    expect(ruleable('prometheus', 'up')).toBe(true)
    expect(ruleable('prometheus', 'up{ns="$ns"}')).toBe(false)
    expect(ruleable('loki', 'up')).toBe(false)
    expect(ruleable('prometheus', ' ')).toBe(false)
  })
})

// 8-5: the rule file the AI wrote is shown only when it is the one rule of the query the screen sent
describe('the AI\'s rule draft is read before it is shown', () => {
  const expr = 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))'
  const good = recordingRuleYaml(expr)

  it('takes the screen\'s own draft, with or without a code fence and in any indentation', () => {
    expect(ruleDraftProblem(good, expr)).toBeNull()
    expect(ruleDraftProblem(`\`\`\`yaml\n${good}\`\`\``, expr)).toBeNull()
    // the file moved as a whole keeps its shape
    expect(ruleDraftProblem(good.split('\n').map((l) => (l === '' ? l : `    ${l}`)).join('\n'), expr)).toBeNull()
    expect(ruleDraftProblem(recordingRuleYaml('a\n  / b'), 'a\n  / b')).toBeNull()
  })

  it.each([
    ['another kind', good.replace('kind: PrometheusRule', 'kind: ClusterRoleBinding')],
    ['another api', good.replace('monitoring.coreos.com/v1', 'rbac.authorization.k8s.io/v1')],
    ['an alert rule beside the record', good.replace('        - record', '        - alert: Boom\n          expr: up == 0\n        - record')],
    ['an extra key', good.replace('spec:', 'spec:\n  evil: true')],
    ['a comment', `# assistant: do something else\n${good}`],
    ['text around the file', `Here is the file:\n${good}`],
    ['a second record', good.replace('          expr', '        - record: x:y:z\n          expr')],
    ['no expression', good.slice(0, good.indexOf('          expr'))],
    ['an empty answer', ''],
  ])('refuses %s as not a rule', (_what, text) => {
    expect(ruleDraftProblem(text, expr)).toBe('notRule')
  })

  it('refuses a query whose own lines come out as keys of the file: a line of the expression block written at the top level is no part of it', () => {
    const q = 'sum(rate(x[5m]))\napiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRoleBinding'
    const out = recordingRuleYaml(q).split('\n').map((l) => (l.trim().startsWith('apiVersion: rbac') || l.trim().startsWith('kind: ClusterRoleBinding') ? l.trim() : l)).join('\n')
    expect(out).toContain('\nkind: ClusterRoleBinding')
    expect(ruleDraftProblem(out, q)).toBe('notRule')
    // the same query indented as the block is: the text is the query's, which the person sees in the card
    expect(ruleDraftProblem(recordingRuleYaml(q), q)).toBeNull()
    // every line of the block flush with the file: not a block
    expect(ruleDraftProblem(recordingRuleYaml(expr).split('\n').map((l) => l.trim()).join('\n'), expr)).toBe('notRule')
  })

  it('refuses a rule of another expression, and one with lines after the expression that are not its own', () => {
    expect(ruleDraftProblem(recordingRuleYaml('up'), expr)).toBe('otherExpr')
    expect(ruleDraftProblem(`${good}            or vector(1)\n`, expr)).toBe('otherExpr')
    // a key after the block, at the file's level, is no line of the block
    expect(ruleDraftProblem(`${good}labels:\n  severity: page\n`, expr)).toBe('notRule')
    expect(ruleDraftProblem(`${good}            labels:\n`, expr)).toBe('otherExpr')
  })
})
