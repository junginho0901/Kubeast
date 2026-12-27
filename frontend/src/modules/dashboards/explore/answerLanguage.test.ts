import { describe, expect, it } from 'vitest'

import { answerFit } from './answerLanguage'
import type { QueryStore } from './completion'

// The AI's query is judged before it goes into a box: a correct query of the store is never held back, one that can only
// be another language is, and what cannot be told goes in with a notice.

const RIGHT: Record<QueryStore, string[]> = {
  prometheus: [
    'up @ 1700000000', 'sum(a) / sum(b) > 0.5', 'absent_over_time(x{a="b"}[10m])',
    'rate(node_cpu_seconds_total{mode!="idle"}[5m])', '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))', 'count(kube_pod_status_phase{phase!~"Running|Succeeded"} == 1) or vector(0)', 'label_replace(up, "a", "$1", "job", "(.*)")', 'max_over_time(up[1h:5m])', 'a / on (pod) group_left (node) kube_pod_info', 'increase(errors_total[1h] offset 1d)', 'time() - process_start_time_seconds', 'sum without (pod) (x) > bool 1', '# restarts\nchanges(kube_pod_container_status_restarts_total[15m])',
    'up', 'sum(rate(http_requests_total{job="api"}[5m]))', 'sum by (namespace) (kube_pod_info)', 'histogram_quantile(0.99, sum by (le) (rate(x_bucket[$__rate_interval])))',
    '{__name__=~"up|down"}', 'topk(5, container_memory_working_set_bytes{namespace="$namespace"})', 'up == 0', 'vector(1)',
  ],
  loki: [
    'sum(rate({a="b"}[5m])) / sum(rate({a="c"}[5m]))', '{a="b"} | json | status_code >= 500',
    '{app="a"} != "debug"', '{app="a"} !~ "probe|health"', '{app="a"} | pattern "<ip> <_>"', '{app="a"} | regexp "(?P<code>\\\\d{3})"', '{app="a"} | unpack', 'bytes_rate({app="a"}[5m])', 'sum(rate({app="a"} | json | unwrap latency [5m])) by (app)', 'quantile_over_time(0.99, {app="a"} | logfmt | unwrap duration(took) [5m]) by (app)', '{app="a"} | label_format level=severity', '{namespace=~"a|b", pod!=""} | drop __error__', 'count_over_time({app="a"}[1h] offset 1d) > 10', '{app="a"} |= "x" != "y"',
    'vector(1)', '# don\'t count health\n{app="a"} != "it\'s fine"',
    '{k8s_namespace_name="alpha"}', '{app="api"} |= "error"', '{app="api"} | json | level="error" | line_format "{{.msg}}"', 'sum by (pod) (count_over_time({app="api"}[5m]))',
    'topk(3, sum by (app) (rate({env="prod"} |~ "timeout|refused" [1m])))', '{app=~".+"} !~ "health"', '{app="a"} | logfmt | duration > 1s',
  ],
  victorialogs: [
    '{resource.team="a"} error', '{span.kind="job"} | fields _msg', 'count(timeout) warn', 'handler{app="x"} | fields _time', 'error{app="x"} AND warn | limit 10', '{app="a"} | decolorize', '{app="a"} | keep _msg | drop trace_id', '_msg:re("a[0-9]") | limit 5', '{app="a"} seq("x", "y")', '{app="a"} | stats by (_time:5m) sum(bytes) total', 'user_id:in({app="a"} | fields user_id)', 'json',
    '{app="nginx"} !~"health"', '{app="nginx"} !="x"', '_time:1h AND NOT level:debug', 'level:in(error, warn)', 'status:range[500, 599]', 'request.path:="/pay" | fields _time, _msg', '* | top 10 by (pod)', 'error | uniq by (k8s_namespace_name)', '_msg:~"time.*out" | limit 100', '(error OR warn) app:api', 'duration:>1s | math duration * 2 as d',
    'error', 'k8s_namespace_name:="alpha"', '_time:5m error', '{app="nginx"} error', '_stream:{app="nginx"} | stats count()', 'level:error | stats by (pod) count() hits', 'log.level:warn AND "time out"',
    '* | sort by (_time) desc | limit 10', 'sum error', 'count',
  ],
  tempo: [
    '{ duration > 1s && status = error } | select(span.http.route)',
    '4bf92f3577b34da6a3ce929d0e0e4736', '{ duration > 500ms }', '{ kind = server && status != ok }', '{ resource.k8s.namespace.name = "alpha" }', '{ span.db.system =~ "postgres|mysql" }', '{ resource.service.name = "a" } && { resource.service.name = "b" }', '{ status = error } | by(resource.service.name) | count() > 1', '{ } | avg(duration) > 1s', '{ resource.service.name = "a" && !(span.http.method = "GET") }', '{ } | quantile_over_time(duration, .9)', '{ rootServiceName = "api" }', '{ .http.url != nil }',
    '{}', '{ resource.service.name = "checkout" && duration > 1s }', '{ status = error }', '{ name = "GET /pay" }', '{ span.http.status_code >= 500 } | count() > 2',
    '{ .region = "a" } >> { kind = server }', '{ resource.service.name = "api" } | rate() by (span.http.route)',
  ],
}

const OTHER: Record<QueryStore, string[]> = {
  prometheus: ['{app="api"} |= "error"', '{ resource.service.name = "checkout" }', '_time:5m error'],
  loki: ['sum(up)', 'error', 'sum(rate(http_requests_total{job="api"}[5m]))', 'kube_pod_info{namespace="alpha"}', '{ resource.service.name = "checkout" }', 'k8s_namespace_name:="alpha"'],
  victorialogs: ['{app="api"} | json', '{app="api"} | logfmt | duration > 1s', '{app="api"} | line_format "{{.msg}}"', '{ duration > 500ms }', '{ status = error && duration > 1s }', '{ span.db.system = "pg" } >> { kind = server }', '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))', 'avg_over_time(up[$__interval])', 'sum without (pod) (x)', 'sum(up)', 'sum by (pod) (count_over_time({app="api"}[5m]))', '{app="api"} |= "error"', '{ resource.service.name = "checkout" }', 'kube_pod_info{namespace="a"}', 'rate(x[5m])'],
  tempo: ['sum(up)', 'error', '{app="api"} |= "error"', 'kube_pod_info{namespace="a"}', '_time:5m error'],
}

describe.each(Object.keys(RIGHT) as QueryStore[])('the AI query of a %s box', (store) => {
  it.each(RIGHT[store])('takes %s', async (expr) => {
    expect(await answerFit(store, expr)).toBe('ok')
  })

  it.each(OTHER[store])('holds back %s', async (expr) => {
    expect(await answerFit(store, expr)).toBe('other')
  })
})

describe('what cannot be told', () => {
  it.each([['prometheus', 'sum(rate(up[5m])'], ['loki', '{app="api"} | unknownstage(x)'], ['victorialogs', 'level:(error'], ['victorialogs', 'sum (timeout OR refused)'], ['victorialogs', '{app="a"} | severity="error"'], ['tempo', '{ status = error } | unknownstage(']] as const)('goes in with a notice: %s %s', async (store, expr) => {
    expect(await answerFit(store, expr)).toBe('unsure')
  })
})

// no LogsQL mark and another language's parser reads it, with what only that language writes: it goes in, with a notice
describe('a query of another language in a LogsQL box', () => {
  it.each([
    '{ status = error }', '{ kind = server } | rate()', '{ span:status = error }', '{app="api"} | status >= 500', '{app="api"} | pattern "<ip> <_>"', 'up == 0', 'time() - container_start_time_seconds',
  ])('is not taken without a notice: %s', async (expr) => {
    expect(await answerFit('victorialogs', expr)).not.toBe('ok')
  })
})

describe('correct LogsQL that looks like another language goes in without a notice', () => {
  it.each([
    // a quoted regexp filter
    '{name=~"api.*"}', '{status=~"5.."}', '{kind=~"Deploy.*"}', '{duration=~"1.*"}', '{kind=~"Job|CronJob"} | rate()',
    // words before a parenthesis or a number that are no function and no duration
    'round (robin or balancer)', 'vector (error or warn)', 'changes (applied or rejected)', 'delta (sync)', 'absent (user)', 'clamp (x)', 'consumer offset 1024', 'commit offset 5',
    // a comment's words
    '# shop - errors\nlevel:error', '# errors / minute\nstatus:500', '# 결제 - 오류\nlevel:error', 'level:error # shop - errors', '# a == b\nerror',
  ])('%s', async (expr) => {
    expect(await answerFit('victorialogs', expr)).toBe('ok')
  })

  it.each(['floor(process_open_fds)', 'sort_desc(kube_pod_info)', 'group by (node) (kube_pod_info)', 'node_load1 > 4'])('and PromQL does not: %s', async (expr) => {
    expect(await answerFit('victorialogs', expr)).not.toBe('ok')
  })
})

// a comment inside { is read as blanks, which TraceQL's mark must not go over again from each of them
describe('a long comment inside braces', () => {
  it('is judged at once', async () => {
    await answerFit('victorialogs', '{a="b"}')
    const at = performance.now()
    await answerFit('victorialogs', `{ #${'x'.repeat(60_000)}\n a:b }`)
    expect(performance.now() - at).toBeLessThan(1000)
  })
})
