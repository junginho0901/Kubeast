import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// docs/target-stack.md followed from nothing: scripts/kind-target-stack.sh up and register make a kind cluster
// (TARGET_CLUSTER, default kubeast-target) holding the standard stack and register it with Kubeast. Here that cluster's
// Prometheus, log store and trace store are named through the API (Admin → Clusters → Edit's fields) and read back
// through the existing routes: the metrics equal a direct query to Prometheus, a search finds the cluster's log lines
// under the default OTLP label names, a trace is found by k8s.cluster.name, and the service graph metrics carry the
// namespace on both sides. A heavy run (one more kind cluster, six charts): off unless E2E_TARGET_STACK=1, and run alone,
// not beside other specs.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const TARGET = process.env.TARGET_CLUSTER || 'kubeast-target'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })
const PROM = 'monitoring/prometheus-operated:9090'
const FRONT = 'ts-front'
const BACK = 'ts-back'
const NS = 'default'

function kubectlFor(kindName: string): ((args: string, input?: string) => string) | null {
  try {
    const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-target-stack-')), 'kubeconfig')
    fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
    return (args: string, input?: string) =>
      execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  } catch {
    return null
  }
}

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

// one OTLP/JSON batch per trace: a client span of ts-front and the server span of ts-back under it, ending now (the
// metrics-generator drops spans that ended more than 30 s before they came)
const SEND = [
  'i=0',
  'while [ $i -lt 8 ]; do',
  '  i=$((i+1))',
  '  e=$(date +%s)000000000; s=$(( $(date +%s) - 1 ))000000000',
  '  t=$(printf "%032x" $((i * 7919 + $(date +%s))))',
  '  c=$(printf "%016x" $((i * 31 + 1)))',
  '  v=$(printf "%016x" $((i * 31 + 2)))',
  `  r() { printf '{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"%s"}},{"key":"k8s.cluster.name","value":{"stringValue":"${TARGET}"}},{"key":"k8s.namespace.name","value":{"stringValue":"${NS}"}}]},"scopeSpans":[{"spans":[%s]}]}' "$1" "$2"; }`,
  '  cs=$(printf \'{"traceId":"%s","spanId":"%s","name":"GET /back","kind":3,"startTimeUnixNano":"%s","endTimeUnixNano":"%s"}\' "$t" "$c" "$s" "$e")',
  '  ss=$(printf \'{"traceId":"%s","spanId":"%s","parentSpanId":"%s","name":"GET /back","kind":2,"startTimeUnixNano":"%s","endTimeUnixNano":"%s"}\' "$t" "$v" "$c" "$s" "$e")',
  `  curl -sf -X POST -H 'Content-Type: application/json' -d "{\\"resourceSpans\\":[$(r ${FRONT} "$cs"),$(r ${BACK} "$ss")]}" http://tempo.tempo.svc:4318/v1/traces`,
  'done',
].join('\n')

test.describe('the standard target stack of docs/target-stack.md', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(300_000)
  const target = process.env.E2E_TARGET_STACK === '1' ? kubectlFor(TARGET) : null
  let admin = ''
  let id = ''

  const directProm = (expr: string): number => {
    const out = JSON.parse(target!(`get --raw "/api/v1/namespaces/monitoring/services/kube-prometheus-stack-prometheus:9090/proxy/api/v1/query?query=${encodeURIComponent(expr)}"`))
    const r = out.data.result as { value: [number, string] }[]
    return r.length ? Number(r[0].value[1]) : -1
  }
  const viaKubeast = async (request: APIRequestContext, expr: string): Promise<number> => {
    const res = await request.get(`/api/v1/cluster/prometheus/query?cluster=${id}&query=${encodeURIComponent(expr)}`, { headers: bearer(admin) })
    expect(res.status(), await res.text()).toBe(200)
    const r = (await res.json()).results as { metric: Record<string, string>; value: number | string | null }[]
    return r.length ? Number(r[0].value) : -1
  }

  test.beforeAll(async ({ request }) => {
    test.skip(!target, 'set E2E_TARGET_STACK=1 after scripts/kind-target-stack.sh up and register')
    admin = await login(request)
    const list = await (await request.get('/api/v1/clusters', { headers: bearer(admin) })).json()
    const items = (Array.isArray(list) ? list : list.items) as { id: string; display_name: string }[]
    const found = items.find((c) => c.display_name === TARGET)
    expect(found, `cluster ${TARGET} is not registered — run scripts/kind-target-stack.sh register`).toBeTruthy()
    id = found!.id
    const res = await request.patch(`/api/v1/clusters/${id}`, {
      headers: bearer(admin),
      data: {
        prometheus_service: PROM,
        log_search_service: 'loki/loki:3100',
        log_search_cluster_label: TARGET,
        trace_store_service: 'tempo+tempo/tempo:3200',
        trace_store_cluster_value: TARGET,
      },
      failOnStatusCode: false,
    })
    expect(res.status(), await res.text()).toBe(200)
    // spans of two services, a call between them, for the service graph
    target!('delete pod ts-send --ignore-not-found')
    target!(`run ts-send --image=curlimages/curl:8.11.1 --restart=Never --command -- sh -c '${SEND.replace(/'/g, `'\\''`)}'`)
  })

  test('Prometheus is found and its cAdvisor, kube-state-metrics and node-exporter series equal a direct read', async ({ request }) => {
    const status = await (await request.get(`/api/v1/cluster/prometheus/status?cluster=${id}`, { headers: bearer(admin) })).json()
    expect(status.available, JSON.stringify(status)).toBe(true)
    for (const expr of [
      'count(count by (node) (container_memory_working_set_bytes{id!=""}))',
      'count(kube_node_info)',
      'count(node_uname_info)',
    ]) {
      await expect.poll(() => directProm(expr), { message: expr, timeout: 120_000 }).toBeGreaterThan(0)
      expect(await viaKubeast(request, expr), expr).toBe(directProm(expr))
    }
  })

  test("the cluster's log lines are found under the default OTLP label names", async ({ request }) => {
    const status = await (await request.get(`/api/v1/cluster/logsearch/status?cluster=${id}`, { headers: bearer(admin) })).json()
    expect(status, JSON.stringify(status)).toMatchObject({ available: true, label_name: 'k8s_cluster_name', cluster_label: TARGET })
    await expect
      .poll(async () => {
        const res = await request.get(`/api/v1/namespaces/kube-system/logsearch?cluster=${id}&since=10m`, { headers: bearer(admin), failOnStatusCode: false })
        return res.status() === 200 ? ((await res.json()).lines as unknown[]).length : -1
      }, { timeout: 120_000 })
      .toBeGreaterThan(0)
  })

  test('a trace is found by k8s.cluster.name', async ({ request }) => {
    const q = encodeURIComponent(`{ resource.k8s.cluster.name = "${TARGET}" && resource.service.name = "${FRONT}" }`)
    await expect
      .poll(async () => {
        const res = await request.get(`/api/v1/cluster/traces/search?cluster=${id}&q=${q}`, { headers: bearer(admin), failOnStatusCode: false })
        return res.status() === 200 ? ((await res.json()).traces as unknown[] | undefined)?.length ?? 0 : -1
      }, { timeout: 120_000 })
      .toBeGreaterThan(0)
  })

  test('the service graph metrics carry the namespace on both sides', async () => {
    const expr = `count(traces_service_graph_request_total{client="${FRONT}",server="${BACK}",client_k8s_namespace_name="${NS}",server_k8s_namespace_name="${NS}"})`
    await expect.poll(() => directProm(expr), { message: expr, timeout: 120_000 }).toBeGreaterThan(0)
  })

  test.afterAll(async () => {
    if (target) {
      try { target('delete pod ts-send --ignore-not-found') } catch { /* the cluster is deleted with scripts/kind-target-stack.sh down */ }
    }
  })
})
