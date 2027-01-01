// The Dashboards and Explore screens' requests. Loaded when one of them first asks, so the screen the demo opens on does
// not carry it. There is no query engine: each query of the three dashboards is a row of the table below, computed from
// the sample cluster, so its numbers agree with the other screens. Anything else is "not in the demo".
import workloads from '../.release/services/dashboards-service-go/internal/templates/files/k8s-workloads.json'
import podHealth from '../.release/services/dashboards-service-go/internal/templates/files/k8s-pod-health.json'
import serviceOverview from '../.release/services/dashboards-service-go/internal/templates/files/service-overview.json'
import { all, created, podMetrics, podStatusText } from './cluster'
import { crashEnded, incident, signalAt } from './logs'

type Row = Record<string, any>
type Labels = Record<string, string>
export interface DashboardReply { status: number; data?: unknown }
const ok = (data: unknown): DashboardReply => ({ status: 200, data })
const missing = (detail: string): DashboardReply => ({ status: 404, data: { detail } })

// ---- The documents: the release's starter dashboards, shown for the selected cluster with commerce chosen

export const documents: Row[] = [podHealth, workloads, serviceOverview].map((file: Row) => {
  const dashboard = JSON.parse(JSON.stringify(file.dashboard)) as Row
  Object.assign(dashboard.metadata, { id: file.id, version: 1, tags: file.tags.filter((t: string) => t !== 'template') })
  for (const v of dashboard.spec.variables) if (v.name === 'namespace') v.current = { value: 'commerce', text: 'commerce' }
  // one cluster here: no picker for it, nor the note that no panel uses it
  for (const v of dashboard.spec.variables) if (v.kind === 'cluster') v.hide = 2
  // Service overview has no variable of its own; the demo adds one, so its services can be chosen
  if (file.id === 'service-overview') {
    dashboard.spec.variables.push({ name: 'service', label: 'Service', kind: 'query', store: 'prometheus', query: { fn: 'label_values', expr: 'traces_spanmetrics_calls_total', label: 'service' }, refresh: 'timeRange', multi: true, includeAll: true, allValue: '.*', current: { value: '$__all', text: 'All' } })
    for (const panel of Object.values<Row>(dashboard.spec.panels)) for (const q of panel.queries) q.expr = q.expr.replaceAll('{span_kind=', '{service=~"$service",span_kind=')
  }
  return dashboard
})
const envelope = (dashboard: Row) => ({ dashboard, visibility: 'shared', owner_user_id: 'platform-operator', created_at: created, updated_at: created })
const stars = new Set<string>(['k8s-pod-health'])
const summary = (d: Row) => ({ id: d.metadata.id, name: d.metadata.name, title: d.metadata.title, description: d.metadata.description, folder: d.metadata.id === 'service-overview' ? 'Commerce' : 'Platform/Kubernetes', tags: d.metadata.tags, scope: d.metadata.scope, visibility: 'shared', owner_user_id: 'platform-operator', version: 1, updated_at: created })

// ---- The samples each query sums

interface Sample { labels: Labels; value: (at: number, window: number) => number | null }

const born = (p: Row) => Date.parse(p.metadata.creationTimestamp)
const wobble = (text: string, at: number) => Math.sin(at / 420 + [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7))
const crashing = (p: Row) => (p.status.containerStatuses || []).some((c: Row) => c.state?.waiting?.reason === 'CrashLoopBackOff')
const restartsBetween = (p: Row, at: number, window: number) => {
  if (!crashing(p)) return 0
  const from = born(p)
  const ended = (t: number) => (t * 1000 < from ? 0 : crashEnded(from, t * 1000))
  return Math.max(0, ended(at) - ended(at - window))
}
const cpuMilli = (v: unknown) => (typeof v !== 'string' ? 0 : v.endsWith('m') ? parseFloat(v) : parseFloat(v) * 1000)
const bytes = (v: unknown) => (typeof v !== 'string' ? 0 : parseFloat(v) * (v.endsWith('Gi') ? 1073741824 : v.endsWith('Mi') ? 1048576 : v.endsWith('Ki') ? 1024 : 1))
const podLabels = (p: Row): Labels => ({ namespace: p.metadata.namespace, pod: p.metadata.name })

// What each running Pod uses now (the Pods screen's figures), moved a little over time; checkout-api's Pod also rises
// after the change, as the chat's graph does. A Pod has no value before it was made.
function usage(of: 'cpu' | 'memory'): Sample[] {
  const made = new Map(all('Pod').map((p) => [p.metadata.namespace + '/' + p.metadata.name, born(p)]))
  return podMetrics().map((m) => {
    const key = m.namespace + '/' + m.name, now = Date.now() / 1000
    const current = of === 'cpu' ? parseFloat(m.cpu) / 1000 : parseFloat(m.memory) * 1048576
    const shape = (at: number) => (1 + (of === 'cpu' ? 0.08 : 0.025) * wobble(key + of, at)) * (of === 'cpu' && m.name.startsWith('checkout-api') ? signalAt('cpu', at) / 0.08 : 1)
    const scale = current / shape(now)
    return { labels: { namespace: m.namespace, pod: m.name }, value: (at) => (at * 1000 < (made.get(key) ?? 0) ? null : scale * shape(at)) }
  })
}
function declared(kind: 'requests' | 'limits', resource: 'cpu' | 'memory'): Sample[] {
  return all('Pod').flatMap((p) => {
    const total = p.spec.containers.reduce((n: number, c: Row) => n + (resource === 'cpu' ? cpuMilli(c.resources?.[kind]?.cpu) / 1000 : bytes(c.resources?.[kind]?.memory)), 0)
    return total > 0 ? [{ labels: podLabels(p), value: () => total }] : []
  })
}
const restarts = (): Sample[] => all('Pod').map((p) => ({ labels: podLabels(p), value: (at, window) => restartsBetween(p, at, window) }))

// The span metrics of commerce's services: requests a second, the share that fails and the p95 in seconds.
const RATES: Record<string, number> = { 'checkout-api': 38, storefront: 96, catalog: 64, search: 41, recommendations: 9 }
const spans = () => all('Deployment', 'commerce').map((d) => String(d.metadata.name))
// while checkout-api fails its callers ask again, so its requests rise with its errors
const retried = (service: string, at: number) => (service === 'checkout-api' ? 1 + 0.9 * Math.max(0, signalAt('errors', at) - 0.4) / 6.2 : 1)
const rateOf = (service: string, at: number) => (RATES[service] ?? 12) * (1 + 0.07 * wobble(service, at)) * retried(service, at)
const errorShare = (service: string, at: number) => (service === 'checkout-api' ? signalAt('errors', at) / 100 : 0.0015 + 0.001 * (1 + wobble(service + 'e', at)))
const p95Of = (service: string, at: number) => (service === 'checkout-api' ? signalAt('latency', at) : 0.06 + ((RATES[service] ?? 12) % 7) / 100 + 0.01 * wobble(service + 'l', at))

// ---- The query table

type Matcher = { label: string; op: string; value: string }
type Keep = (labels: Labels) => boolean
export interface Series { metric: Labels; at: (seconds: number) => number | null }
interface QueryRow { panel: string; about: { en: string; ko: string }; series: (keep: Keep, window: number) => Series[] }

// Samples kept, grouped by the labels named and added up.
function sum(samples: Sample[], by: string[], keep: Keep, window: number): Series[] {
  const groups = new Map<string, { metric: Labels; of: Sample[] }>()
  for (const s of samples.filter((x) => keep(x.labels))) {
    const metric = Object.fromEntries(by.map((label) => [label, s.labels[label]]))
    const key = JSON.stringify(metric)
    if (!groups.has(key)) groups.set(key, { metric, of: [] })
    groups.get(key)!.of.push(s)
  }
  return [...groups.values()].map(({ metric, of }) => ({
    metric,
    at: (t) => { const values = of.map((s) => s.value(t, window)).filter((v): v is number => v !== null); return values.length ? values.reduce((a, b) => a + b, 0) : null },
  }))
}
function ratio(top: Series[], bottom: Series[]): Series[] {
  return top.flatMap((s) => {
    const under = bottom.find((b) => JSON.stringify(b.metric) === JSON.stringify(s.metric))
    return under ? [{ metric: s.metric, at: (t: number) => { const a = s.at(t), b = under.at(t); return a === null || !b ? null : a / b } }] : []
  })
}
const highest = (series: Series[], n = 10) => { const now = Date.now() / 1000; return [...series].sort((a, b) => (b.at(now) ?? 0) - (a.at(now) ?? 0)).slice(0, n) }
// The mean of a value over the window before each time, for the queries over the whole range.
const over = (value: (at: number) => number, at: number, window: number) => Array.from({ length: 13 }, (_, i) => value(at - (window * i) / 12)).reduce((a, b) => a + b, 0) / 13
const perService = (value: (service: string, at: number, window: number) => number, keep: Keep, window: number): Series[] =>
  spans().filter((service) => keep({ service })).map((service) => ({ metric: { service }, at: (t) => value(service, t, window) }))

const fixed = (metric: Labels, value: number): Series => ({ metric, at: () => value })

const rows: Record<string, Omit<QueryRow, 'panel'>> = {
  'k8s-pod-health/phase': {
    about: { en: 'It counts the Pods in each phase. A Pod whose container keeps restarting still counts as Running.', ko: '단계별 Pod 수입니다. 컨테이너가 계속 다시 시작하는 Pod도 단계는 Running으로 셉니다.' },
    series: (keep) => {
      const counts = new Map<string, number>()
      for (const p of all('Pod')) if (keep({ ...podLabels(p), phase: p.status.phase })) counts.set(p.status.phase, (counts.get(p.status.phase) ?? 0) + 1)
      return [...counts].map(([phase, n]) => fixed({ phase }, n))
    },
  },
  'k8s-pod-health/waiting': {
    about: { en: 'It lists the containers that wait, with the reason the kubelet gives.', ko: '대기 중인 컨테이너와 kubelet이 알려 준 까닭입니다.' },
    series: (keep) => all('Pod').flatMap((p) => (p.status.containerStatuses || []).flatMap((c: Row) => {
      const reason = c.state?.waiting?.reason
      const labels = { ...podLabels(p), reason: String(reason) }
      return reason && keep(labels) ? [fixed(labels, 1)] : []
    })),
  },
  'k8s-pod-health/short-deploy': {
    about: { en: 'It shows how many replicas each short Deployment is missing.', ko: '복제본이 모자란 Deployment와 모자란 수입니다.' },
    series: (keep) => all('Deployment').flatMap((d) => {
      const short = (d.spec.replicas ?? 1) - (d.status.availableReplicas ?? 0)
      const labels = { namespace: d.metadata.namespace, deployment: d.metadata.name }
      return short > 0 && keep(labels) ? [fixed(labels, short)] : []
    }),
  },
  'k8s-pod-health/restart-rate': {
    about: { en: 'It adds up the container restarts of each namespace in each step.', ko: '네임스페이스마다 구간별 컨테이너 재시작 수를 더한 값입니다.' },
    series: (keep, window) => sum(restarts(), ['namespace'], keep, window),
  },
  'k8s-workloads/cpu-use': {
    about: { en: 'It is the CPU each running Pod of the namespace uses, in cores.', ko: '네임스페이스에서 실행 중인 Pod별 CPU 사용량(코어)입니다.' },
    series: (keep, window) => sum(usage('cpu'), ['namespace', 'pod'], keep, window),
  },
  'k8s-workloads/mem-use': {
    about: { en: 'It is the memory each running Pod of the namespace holds.', ko: '네임스페이스에서 실행 중인 Pod별 메모리 사용량입니다.' },
    series: (keep, window) => sum(usage('memory'), ['namespace', 'pod'], keep, window),
  },
  'k8s-workloads/cpu-req': {
    about: { en: 'It divides the CPU each namespace uses by the CPU its Pods request. A low share means requests are larger than use.', ko: '네임스페이스의 CPU 사용량을 요청량으로 나눈 값입니다. 낮으면 요청이 사용량보다 큽니다.' },
    series: (keep, window) => ratio(sum(usage('cpu'), ['namespace'], keep, window), sum(declared('requests', 'cpu'), ['namespace'], keep, window)),
  },
  'k8s-workloads/mem-lim': {
    about: { en: 'It divides the memory each namespace holds by its limits. A share near 100% leaves little room before a container is stopped.', ko: '네임스페이스의 메모리 사용량을 상한으로 나눈 값입니다. 100%에 가까우면 컨테이너가 종료되기까지 여유가 적습니다.' },
    series: (keep, window) => ratio(sum(usage('memory'), ['namespace'], keep, window), sum(declared('limits', 'memory'), ['namespace'], keep, window)),
  },
  'k8s-workloads/restarts-top': {
    about: { en: 'It ranks the Pods of the namespace by restarts in the range.', ko: '선택한 범위에서 재시작이 많은 순서의 Pod입니다.' },
    series: (keep, window) => highest(sum(restarts(), ['namespace', 'pod'], keep, window)),
  },
  'service-overview/rate': {
    about: { en: 'It is the number of requests each service answers a second.', ko: '서비스마다 초당 처리하는 요청 수입니다.' },
    series: (keep, window) => perService((s, t) => rateOf(s, t), keep, window),
  },
  'service-overview/errors': {
    about: { en: 'It is the share of each service’s requests that end in an error.', ko: '서비스별 요청 가운데 오류로 끝난 비율입니다.' },
    series: (keep, window) => perService((s, t) => errorShare(s, t), keep, window),
  },
  'service-overview/p95': {
    about: { en: 'It is the time within which 95% of each service’s requests finish.', ko: '서비스별 요청의 95%가 끝나는 시간입니다.' },
    series: (keep, window) => perService((s, t) => p95Of(s, t), keep, window),
  },
  'service-overview/top-errors': {
    about: { en: 'It ranks the services by their share of errors over the whole range.', ko: '선택한 범위 전체의 오류 비율이 높은 서비스 순서입니다.' },
    series: (keep, window) => highest(perService((s, t, w) => over((at) => errorShare(s, at), t, w), keep, window)),
  },
  'service-overview/top-p95': {
    about: { en: 'It ranks the services by p95 latency over the whole range.', ko: '선택한 범위 전체의 p95 지연이 긴 서비스 순서입니다.' },
    series: (keep, window) => highest(perService((s, t, w) => over((at) => p95Of(s, at), t, w), keep, window)),
  },
}

// A query without its matchers, range windows and spaces: what is left tells the table's rows apart.
const shape = (expr: string) => expr.replace(/\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*\}/g, '').replace(/\[[^\]]*\]/g, '[]').replace(/\s+/g, '')
const matchersOf = (expr: string): Matcher[] => [...expr.matchAll(/([A-Za-z_]\w*)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"/g)].map(([, label, op, value]) => ({ label, op, value: value.replace(/\\(.)/g, '$1') }))

const table = new Map<string, { row: QueryRow; own: Set<string> }>()
for (const d of documents) {
  for (const [panel, spec] of Object.entries<Row>(d.spec.panels)) {
    const key = d.metadata.id + '/' + panel
    for (const q of spec.queries) {
      const row = rows[key]
      // the matchers the document writes itself, apart from the ones a variable fills
      if (row) table.set(shape(q.expr), { row: { ...row, panel: key }, own: new Set(matchersOf(q.expr).filter((m) => !m.value.startsWith('$')).map((m) => m.label + m.op + m.value)) })
    }
  }
}

// A matcher the viewer or a variable added keeps the samples that have its label with such a value.
function keeping(filters: Matcher[]): Keep {
  return (labels) => filters.every(({ label, op, value }) => {
    if (!(label in labels)) return true
    let same: boolean
    try { same = op.endsWith('~') ? new RegExp('^(?:' + value + ')$').test(labels[label]) : labels[label] === value } catch { return false }
    return op.startsWith('!') ? !same : same
  })
}
const windowOf = (expr: string) => {
  const m = expr.match(/\[(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+)s)?\]/)
  return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) || 300 : 300
}

/** The series of one query, or null when the table has no such query. */
export function answer(expr: string): { panel: string; about: { en: string; ko: string }; series: Series[] } | null {
  const found = table.get(shape(expr))
  if (!found) return null
  const filters = matchersOf(expr).filter((m) => !found.own.has(m.label + m.op + m.value))
  return { panel: found.row.panel, about: found.row.about, series: found.row.series(keeping(filters), windowOf(expr)) }
}

export const namespaces = () => [...new Set(all('Pod').map((p) => String(p.metadata.namespace)))].sort()
const METRICS = ['container_cpu_usage_seconds_total', 'container_memory_working_set_bytes', 'kube_deployment_spec_replicas', 'kube_deployment_status_replicas_available', 'kube_pod_container_resource_limits', 'kube_pod_container_resource_requests', 'kube_pod_container_status_restarts_total', 'kube_pod_container_status_waiting_reason', 'kube_pod_info', 'kube_pod_status_phase', 'traces_spanmetrics_calls_total', 'traces_spanmetrics_latency_bucket']

function labelValues(label: string | null) {
  if (!label) return { available: true, names: ['__name__', 'deployment', 'namespace', 'phase', 'pod', 'reason', 'service'] }
  const values = label === 'namespace' ? namespaces() : label === 'pod' ? all('Pod').map((p) => String(p.metadata.name)).sort()
    : label === 'service' ? spans().sort() : label === 'phase' ? [...new Set(all('Pod').map((p) => String(p.status.phase)))].sort()
      : label === 'deployment' ? all('Deployment').map((d) => String(d.metadata.name)).sort() : label === '__name__' ? METRICS
        : label === 'reason' ? [...new Set(all('Pod').map(podStatusText))].sort() : []
  return { available: true, values }
}

const round = (v: number) => Number(v.toPrecision(6))
function query(params: URLSearchParams, ranged: boolean): DashboardReply | null {
  const found = answer(params.get('query') || '')
  if (!found) return null
  if (!ranged) {
    const at = Number(params.get('time')) || Date.now() / 1000
    return ok({ available: true, results: found.series.flatMap((s) => { const v = s.at(at); return v === null ? [] : [{ metric: s.metric, value: round(v) }] }) })
  }
  const end = Number(params.get('end')) || Date.now() / 1000, start = Number(params.get('start')) || end - 3600
  const step = Math.max(Number(params.get('step')) || 60, (end - start) / 600, 1)
  const times = Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, i) => start + i * step).filter((t) => t <= Date.now() / 1000 + step)
  return ok({ available: true, results: found.series.map((s) => ({ metric: s.metric, points: times.flatMap((t) => { const v = s.at(t); return v === null ? [] : [{ t, v: round(v) }] }) })).filter((s) => s.points.length) })
}

// ---- "Compare with the range before", as ai-service's screen_analysis.py works it out: no model

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0)
const four = (v: number) => Number(v.toPrecision(4))
// The index that splits the values in two stretches whose means differ most, three at least on each side.
function changePoint(values: Array<number | null>): number | null {
  const points = values.flatMap((v, i) => (v === null ? [] : [{ i, v }]))
  if (points.length < 8) return null
  let best = -1, widest = 0
  for (let k = 3; k < points.length - 2; k++) {
    const gap = Math.abs(mean(points.slice(k).map((p) => p.v)) - mean(points.slice(0, k).map((p) => p.v)))
    if (gap > widest) { best = k; widest = gap }
  }
  return best < 0 ? null : points[best].i
}
function compare(body: Row): DashboardReply {
  const { start, end, step } = body.window as { start: number; end: number; step: number }
  const before = Math.max(1, start - (end - start) * 4)
  const times = (from: number, to: number, by: number) => Array.from({ length: Math.min(2000, Math.floor((to - from) / by) + 1) }, (_, i) => from + i * by)
  const read = (body.queries as Row[]).slice(0, 3), notes: string[] = []
  const queries = read.flatMap((q) => {
    const found = answer(String(q.expr))
    if (!found) { notes.push(q.ref_id + ': ' + 'not in the demo'); return [] }
    const now = found.series.map((s) => times(start, end, step).map((t) => s.at(t)))
    const some = (values: Array<number | null>) => values.filter((v): v is number => v !== null)
    const moved = found.series.map((s, i) => {
      const was = mean(some(times(before, start, step * 4).map((t) => s.at(t)))), is = mean(some(now[i]))
      return { series: Object.entries(s.metric).map(([k, v]) => k + '=' + v).sort().join(', ') || '(no labels)', before: was, after: is, delta: is - was }
    })
    const total = (key: 'before' | 'after') => moved.reduce((n, r) => n + r[key], 0)
    const spread = moved.reduce((n, r) => n + Math.abs(r.delta), 0)
    const summed = times(start, end, step).map((_, i) => { const at = some(now.map((v) => v[i])); return at.length ? at.reduce((a, b) => a + b, 0) : null })
    return [{
      ref_id: q.ref_id, before: four(total('before')), after: four(total('after')), delta: four(total('after') - total('before')), ratio: total('before') ? four(total('after') / total('before')) : null,
      top: moved.filter((r) => r.delta).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 5).map((r) => ({ series: r.series, before: four(r.before), after: four(r.after), delta: four(r.delta), share: spread ? Number((Math.abs(r.delta) / spread).toFixed(3)) : 0 })),
      change_index: changePoint(summed), series_total: moved.length,
    }]
  })
  return ok({ reads: read.length * 2, window: [start, end, step], previous: [before, start, step * 4], queries, notes })
}

// ---- The AI help: a prepared explanation of a panel, and prepared sentences that choose a namespace or a service

const SENTENCES = [
  { name: 'namespace', value: 'commerce', en: 'Show only the commerce namespace', ko: 'commerce 네임스페이스만 보여 줘' },
  { name: 'namespace', value: 'observability', en: 'Switch to the observability namespace', ko: 'observability 네임스페이스로 바꿔 줘' },
  { name: 'namespace', value: 'kube-system', en: 'Show only kube-system', ko: 'kube-system만 보여 줘' },
  { name: 'service', value: 'checkout-api', en: 'Show only checkout-api', ko: 'checkout-api만 보여 줘' },
  { name: 'service', value: 'storefront', en: 'Show only storefront', ko: 'storefront만 보여 줘' },
  { name: 'service', value: 'catalog', en: 'Switch to the catalog service', ko: 'catalog 서비스로 바꿔 줘' },
]
const assisted = (body: Row, say: string, more: Row = {}) => ok({ say, actions: [], ask: [], dropped: [], tries: 1, model: String(body.lang).startsWith('ko') ? '예시 답변(모델 없음)' : 'Sample answers (no model)', ...more })

function explain(body: Row): DashboardReply {
  const ko = String(body.lang).startsWith('ko')
  const queries: Row[] = body.panel?.queries ?? []
  const now = Date.now() / 1000, from = body.window?.start ?? now - 3600, to = body.window?.end ?? now
  const read = queries.flatMap((q) => {
    const found = answer(String(q.expr ?? ''))
    if (!found) return []
    const series = found.series.flatMap((s) => {
      const values = Array.from({ length: 25 }, (_, i) => s.at(from + ((to - from) * i) / 24)).filter((v): v is number => v !== null)
      if (!values.length) return []
      const first = values[0], last = values[values.length - 1]
      return [{ series: Object.values(s.metric).join('/') || String(body.panel?.title ?? ''), last: round(last), min: round(Math.min(...values)), max: round(Math.max(...values)), trend: last > first * 1.1 ? 'rising' : last < first * 0.9 ? 'falling' : 'steady' }]
    }).sort((a, b) => b.max - a.max)
    return [{ refId: String(q.refId ?? 'A'), expr: String(q.expr), about: found.about, series }]
  })
  if (!read.length) return assisted(body, ko ? '체험판은 준비된 패널만 설명합니다.' : 'The demo explains its prepared panels only.')
  const top = read[0].series[0]
  const say = [
    read[0].about[ko ? 'ko' : 'en'],
    top ? (ko ? `이 범위에서 가장 큰 값은 ${top.series}이고, 최대 ${top.max}, 지금 ${top.last}입니다(단위는 패널과 같습니다).` : `The highest in this range is ${top.series}: ${top.max} at most and ${top.last} now, in the panel’s unit.`) : (ko ? '지금은 해당하는 항목이 없습니다.' : 'Nothing matches right now.'),
    Date.now() - incident < 3 * 3600_000 ? (ko ? 'commerce의 checkout-api는 최근 변경 뒤 계속 다시 시작하고 있습니다.' : 'checkout-api in commerce has kept restarting since its latest change.') : '',
    ko ? '(체험판에 준비한 답입니다. 모델을 부르지 않습니다.)' : '(Prepared for the demo; no model is called.)',
  ].filter(Boolean).join('\n\n')
  return assisted(body, say, {
    summary: { reads: read.length, queries: read.map((r) => ({ ref_id: r.refId, series_total: r.series.length, series: r.series.slice(0, 5), series_not_told: Math.max(0, r.series.length - 5) })) },
    evidence: read.map((r) => ({ ref_id: r.refId, store: 'prometheus', query: r.expr, path: '/explore?' + new URLSearchParams({ store: 'prometheus', expr: r.expr, kind: 'timeseries', from: String(Math.round(from * 1000)), to: String(Math.round(to * 1000)), cluster: 'default' }) })),
  })
}

function choose(body: Row): DashboardReply {
  const ko = String(body.lang).startsWith('ko'), text = String(body.text ?? '').toLowerCase()
  const names = new Set((body.view?.variables ?? []).map((v: Row) => v.name))
  const here = SENTENCES.filter((s) => names.has(s.name))
  const asked = here.find((s) => text.includes(s.value))
  if (asked) return assisted(body, ko ? `${asked.name === 'service' ? '서비스' : '네임스페이스'}를 ${asked.value}(으)로 골랐습니다.` : `I chose the ${asked.value} ${asked.name}.`, { actions: [{ id: 'set_variable', args: { name: asked.name, value: asked.value } }] })
  if (!here.length) return assisted(body, ko ? '이 대시보드에는 고를 변수가 없습니다.' : 'This dashboard has no variable to choose.')
  return assisted(body, (ko ? '체험판은 이 문장에만 답합니다.\n' : 'The demo answers these sentences only.\n') + here.map((s) => '• ' + s[ko ? 'ko' : 'en']).join('\n'))
}

/** The answer to a question about one panel (the panel menu's "Ask the AI about this panel" and a value's menu), or null when it names none. */
export function askedPanel(question: string, ko: boolean): { panel: string; expr: string; result: unknown; answer: string } | null {
  for (const d of documents) for (const panel of Object.values<Row>(d.spec.panels)) {
    if (!question.includes(String(panel.title))) continue
    const queries = panel.queries.map((q: Row) => ({ refId: q.refId, expr: String(q.expr).replaceAll('$namespace', 'commerce').replaceAll('$service', '.*').replaceAll('$__rate_interval', '1m0s').replaceAll('$__range', '3600s') }))
    const reply = explain({ lang: ko ? 'ko' : 'en', panel: { title: panel.title, queries } }).data as Row
    return { panel: String(panel.title), expr: queries[0].expr, result: reply.summary ?? {}, answer: String(reply.say) }
  }
  return null
}

/** The floating chat's own suggestions on a dashboard (what it shows, what goes wrong, how to read it), or null for another question. */
export function askedScreen(question: string, id: string, ko: boolean): { answer: string } | null {
  const d = documents.find((one) => one.metadata.id === id)
  if (!d) return null
  const about = Object.entries<Row>(d.spec.panels).map(([key, panel]) => ({ panel: String(panel.title), about: rows[id + '/' + key].about[ko ? 'ko' : 'en'] }))
  const note = ko ? '\n\n(체험판에 준비한 답입니다. 모델을 부르지 않습니다.)' : '\n\n(Prepared for the demo; no model is called.)'
  const list = about.map((p) => `- **${p.panel}**: ${p.about}`).join('\n')
  const services = id === 'service-overview'
  const scoped = (d.spec.variables as Row[]).some((v) => v.name === 'namespace')
  if (/문제|이슈|problem|issue|wrong/i.test(question)) {
    const minutes = Math.round((Date.now() - incident) / 60_000)
    return { answer: (ko
      ? `지금 볼 곳은 commerce의 **checkout-api**입니다. ${minutes}분 전 설정을 바꾼 뒤부터 계속 다시 시작합니다. ${services ? '그 무렵 오류율과 p95 지연이 함께 올랐습니다.' : 'Pod와 재시작 패널에서 이 서비스를 먼저 확인해 보세요.'}`
      : `Look at **checkout-api** in commerce. It has kept restarting since a change ${minutes} minutes ago. ${services ? 'Its error rate and p95 latency rose together around then.' : 'Check this service first in the Pod and restart panels.'}`) + note }
  }
  if (/운영자|어떻게|operator|how should/i.test(question)) {
    return { answer: (ko
      ? (services ? '1. **Error rate**에서 튀는 서비스를 찾습니다.\n2. 같은 시각의 **p95 latency**와 **Requests per second**를 비교합니다.\n3. 패널 메뉴의 "평소와 다른 구간 표시"로 시작 시각을 확인합니다.' : '1. 다시 시작하거나 대기 중인 항목이 있는지 봅니다.\n2. ' + (scoped ? '위쪽에서 네임스페이스를 골라 범위를 좁힙니다.' : '표의 네임스페이스로 어디의 문제인지 확인합니다.') + '\n3. 문제가 있는 Pod의 상세와 로그를 확인합니다.')
      : (services ? '1. Find the service that stands out in **Error rate**.\n2. Compare **p95 latency** and **Requests per second** at the same time.\n3. Use "Show unusual stretches" in the panel menu to see when it started.' : '1. See whether anything restarts or waits.\n2. ' + (scoped ? 'Choose a namespace at the top to narrow the panels.' : 'Read which namespace each row is in.') + '\n3. Open the details and logs of the Pod in trouble.')) + note }
  }
  if (/화면|뭐|무엇|screen|what|this/i.test(question)) return { answer: (ko ? `**${d.metadata.title}** 대시보드입니다.\n\n` : `This is the **${d.metadata.title}** dashboard.\n\n`) + list + note }
  return null
}

// ---- The routes

/** One request of the Dashboards or Explore screens; null for what the demo has not prepared. */
export function dashboardRoute(method: string, route: string, params: URLSearchParams, body: Row): DashboardReply | null | Promise<DashboardReply> {
  if (route === '/ai/screen-assist') {
    if (body.task === 'explain_panel') return explain(body)
    if (body.task === 'adjust_view') return choose(body)
    return assisted(body, String(body.lang).startsWith('ko') ? '체험판은 패널 설명과 필터 고르기만 답합니다.' : 'The demo only explains panels and chooses filters.')
  }
  if (route === '/ai/screen-analysis') return compare(body)
  if (route === '/obs/prometheus/query') return query(params, false)
  if (route === '/obs/prometheus/query_range') return query(params, true)
  if (route === '/obs/prometheus/labels') return ok(labelValues(params.get('label')))
  if (route === '/obs/prometheus/metrics') return ok({ available: true, metrics: METRICS })
  if (route === '/obs/prometheus/query_exemplars') return ok({ available: true, results: [] })

  const one = route.match(/^\/dashboards\/([^/]+)(?:\/(annotations|versions|versions\/1|export|star))?$/)
  const dashboard = one && documents.find((d) => d.metadata.id === decodeURIComponent(one[1]))
  if (dashboard) {
    if (!one[2] && method === 'GET') return ok(envelope(dashboard))
    if (one[2] === 'star') { if (method === 'PUT') stars.add(dashboard.metadata.id); else stars.delete(dashboard.metadata.id); return { status: 204 } }
    if (one[2] === 'annotations' && method === 'GET') return ok({ annotations: [], more: false })
    if (one[2] === 'versions' && method === 'GET') return ok({ items: [{ version: 1, author_user_id: 'platform-operator', message: 'Made from the starter dashboard', created_at: created }] })
    if (one[2] === 'versions/1' && method === 'GET') return ok({ version: 1, dashboard })
    // what the release's own exporter writes of these three documents (make-exports.sh)
    if (one[2] === 'export' && method === 'GET') return import('./exports.json').then((m) => ok((m.default as Row)[dashboard.metadata.id][params.get('format') || 'classic']))
    return null
  }
  if (route === '/dashboards/ai-feedback') return { status: 204 }
  if (method !== 'GET') return null
  if (route === '/dashboards') {
    const q = (params.get('q') || '').toLowerCase(), tags = params.getAll('tag'), uid = params.getAll('uid')
    const items = documents.filter((d) => (!q || (d.metadata.title + ' ' + d.metadata.name).toLowerCase().includes(q)) && tags.every((t) => d.metadata.tags.includes(t))
      && (!params.get('starred') || stars.has(d.metadata.id)) && (!uid.length || uid.includes(d.metadata.id))).map(summary)
    return ok({ items, total: items.length, more: false })
  }
  if (route === '/dashboards/recent') return ok({ items: [], total: 0 })
  if (route === '/dashboards/teams') return ok({ teams: [], more: false, mine: [] })
  if (route === '/dashboards/templates') return ok({ items: [], tag_prefix: 'template:' })
  if (route === '/dashboards/library-panels' || route === '/dashboards/playlists' || route === '/dashboards/saved-views' || route === '/dashboards/panels') return ok({ items: [], total: 0, more: false })
  if (one) return missing('Dashboard not found.')
  return null
}
