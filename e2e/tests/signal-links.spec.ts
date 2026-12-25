import { randomBytes } from 'node:crypto'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// The dashboards module's signal links on a click path: a logs panel's line → its trace in Kubeast's trace view → a
// span → that span's logs in Explore → the line's Pod drawer. A Job of the run sends one span to the trace store and
// an OTLP log with the same trace ID to the log store, as trace-links.spec.ts does, and prints a line without one.
// The links are asked of the query pool (/api/v1/obs/logsearch/status?link=) and each target is held to the store's
// answer: the same trace ID, the same pod, the span's time.
//
// It runs once the trace view is in (TraceWaterfall's span panel with SpanLinks in renderSpanActions, the ?trace=
// drawer): E2E_SIGNAL_LINKS=1, with the dashboards module, the query pool, signal links in auto mode and the trace and
// log stores of E2E_SIGNAL_LINKS_CLUSTER on. It skips with the reason otherwise.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_SIGNAL_LINKS_CLUSTER || 'default'
// the value of the cluster attribute the cluster's spans and streams carry in the stores
const STORE_LABEL = process.env.E2E_SIGNAL_LINKS_LABEL || 'kubeast-b'
const TEMPO_OTLP = process.env.E2E_SIGNAL_LINKS_TEMPO_OTLP || `http://${runKind('kubeast-b')}-control-plane:31318/v1/traces`
const LOKI_OTLP = process.env.E2E_SIGNAL_LINKS_LOKI_OTLP || 'http://loki.loki.svc:3100/otlp/v1/logs'
const NS = 'default'
const SERVICE = 'e2e-links-svc'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })
const attr = (key: string, value: string) => ({ key, value: { stringValue: value } })

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('signal links (after the trace view is joined)', () => {
  let admin = ''
  let skip = ''
  let pod = ''
  const job = `e2e-links-${Date.now().toString(36)}`
  const marker = `${job}-marker`
  const traceId = randomBytes(16).toString('hex')
  const spanId = randomBytes(8).toString('hex')
  const startNs = BigInt(Date.now() - 60_000) * 1_000_000n
  const start = new Date(Number(startNs / 1_000_000n)).toISOString()

  const link = (params: Record<string, string>) =>
    `/api/v1/obs/logsearch/status?${new URLSearchParams({ cluster: CLUSTER, ...params }).toString()}`

  test.beforeAll(async ({ request }) => {
    if (process.env.E2E_SIGNAL_LINKS !== '1') {
      skip = 'runs once the trace view with its span panel is in: set E2E_SIGNAL_LINKS=1'
      return
    }
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    const lines = await (await request.get(link({ link: 'lines' }), { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards') || !features.traceStore?.clusters?.includes(CLUSTER) || !features.logSearch?.clusters?.includes(CLUSTER) || lines.signalLinks?.mode !== 'auto') {
      skip = `the dashboards module, the trace and log stores of ${CLUSTER} and signal links in auto mode must be on`
      return
    }
    const resource = [attr('k8s.cluster.name', STORE_LABEL), attr('k8s.namespace.name', NS), attr('k8s.pod.name', '__POD__'), attr('k8s.container.name', 'emit'), attr('service.name', SERVICE)]
    const span = {
      resourceSpans: [{
        resource: { attributes: resource },
        scopeSpans: [{ spans: [{ traceId, spanId, name: 'GET /pay', kind: 2, startTimeUnixNano: `${startNs}`, endTimeUnixNano: `${startNs + 150_000_000n}`, attributes: [attr('http.route', '/pay')] }] }],
      }],
    }
    const log = { resourceLogs: [{ resource: { attributes: resource }, scopeLogs: [{ logRecords: [{ timeUnixNano: `${startNs + 50_000_000n}`, body: { stringValue: `${marker} paid` }, traceId, spanId }] }] }] }
    const yaml = [
      'apiVersion: batch/v1', 'kind: Job', `metadata: {name: ${job}, namespace: ${NS}}`,
      'spec:', '  backoffLimit: 0', '  template:', '    spec:', '      restartPolicy: Never', '      containers:',
      '        - name: emit', '          image: docker.io/curlimages/curl:8.23.0', '          env:',
      '            - {name: POD_NAME, valueFrom: {fieldRef: {fieldPath: metadata.name}}}',
      `            - {name: SPAN_JSON, value: '${JSON.stringify(span)}'}`,
      `            - {name: LOG_JSON, value: '${JSON.stringify(log)}'}`,
      '          command: [sh, -c]', '          args:', '            - |', '              set -e',
      `              echo "$SPAN_JSON" | sed "s/__POD__/$POD_NAME/" | curl -fsS -o /dev/null -H "Content-Type: application/json" -d @- ${TEMPO_OTLP}`,
      `              echo "$LOG_JSON" | sed "s/__POD__/$POD_NAME/" | curl -fsS -o /dev/null -H "Content-Type: application/json" -d @- ${LOKI_OTLP}`,
      `              echo "${marker} plain"`,
    ].join('\n')
    const create = await request.post(`/api/v1/cluster/resources/yaml/create?cluster=${CLUSTER}`, { headers: bearer(admin), data: { yaml, namespace: NS } })
    expect(create.ok(), await create.text()).toBeTruthy()
    await expect.poll(async () => {
      const res = await request.get(`/api/v1/namespaces/${NS}/logsearch?cluster=${CLUSTER}&q=${marker}`, { headers: bearer(admin) })
      const found: { pod: string; line: string; traceId?: string }[] = res.ok() ? (await res.json()).lines : []
      pod = found.find((l) => l.traceId === traceId)?.pod ?? ''
      return found.length
    }, { timeout: 120_000, intervals: [3000] }).toBe(2)
  })

  test.afterAll(async ({ request }) => {
    if (admin && pod) await request.delete(`/api/v1/namespaces/${NS}/jobs/${job}?cluster=${CLUSTER}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip || !pod, skip || 'the Job sent no line with its trace ID')
  })

  test("a span's links point at the span's own lines, pod and service, and the lines' query gives back the same trace", async ({ request }) => {
    const span = { traceId, spanId, name: 'GET /pay', service: SERVICE, namespace: NS, pod, start, durationMs: '150' }
    const logs = (await (await request.get(link({ link: 'spanToLogs', ...span }), { headers: bearer(admin) })).json()).link.logs
    expect(logs.on).toBe(true)
    expect(logs.filter).toBe('traceId')
    expect(logs.query).toContain(`"${traceId}"`)
    expect(Date.parse(logs.end) - Date.parse(logs.start)).toBe(150 + 4000)
    const read = await request.get(`/api/v1/obs/logsearch/query?${new URLSearchParams({ cluster: CLUSTER, q: logs.query, start: logs.start, end: logs.end, limit: '100' })}`, { headers: bearer(admin) })
    expect(read.status()).toBe(200)
    const got: { line: string; traceId?: string; pod: string }[] = (await read.json()).lines
    expect(got.map((l) => l.line)).toEqual([`${marker} paid`])
    expect(got[0].traceId).toBe(traceId)
    expect(got[0].pod).toBe(pod)

    const target = (await (await request.get(link({ link: 'spanToPod', ...span }), { headers: bearer(admin) })).json()).link.pod
    expect(target).toEqual({ on: true, namespace: NS, pod })
    const traces = (await (await request.get(link({ link: 'podToTraces', namespace: NS, pod, service: SERVICE }), { headers: bearer(admin) })).json()).link.traces
    expect(traces.query).toBe(`{resource.service.name = "${SERVICE}" && resource.k8s.namespace.name = "${NS}"}`)
  })

  test('the click path: a line, its trace, a span, its logs, the Pod drawer', async ({ page }) => {
    const explore = `/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'loki', kind: 'logs', expr: `{k8s_namespace_name="${NS}"} |= "${marker} paid"`, from: 'now-15m', to: 'now' })}`
    await page.goto(explore)
    const line = page.getByTestId('logs-panel-line').filter({ hasText: `${marker} paid` })
    await expect(line).toHaveCount(1, { timeout: 20_000 })
    await line.getByTestId('logs-panel-line-menu').click()
    await page.getByTestId('logs-panel-trace').click()
    await expect(page).toHaveURL(new RegExp(`[?&]trace=${traceId}`), { timeout: 20_000 })

    // the trace view's span panel (TraceWaterfall) draws SpanLinks for the span clicked
    // the waterfall also holds a screen-reader summary that names the span; the span is the row's button
    await page.getByTestId('trace-waterfall').getByRole('button', { name: /GET \/pay/ }).click()
    const links = page.getByTestId('span-links')
    await expect(links.getByTestId('span-link-spanToLogs')).toHaveText('Logs for this span', { timeout: 20_000 })
    await links.getByTestId('span-link-spanToLogs').click()
    await expect(page).toHaveURL(/\/explore\?/, { timeout: 20_000 })
    const url = new URL(page.url())
    expect(url.searchParams.get('store')).toBe('loki')
    expect(url.searchParams.get('expr')).toContain(traceId)
    const back = page.getByTestId('logs-panel-line').filter({ hasText: `${marker} paid` })
    await expect(back).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('logs-panel-line')).toHaveCount(1)

    await back.getByTestId('logs-panel-line-menu').click()
    await page.getByTestId('logs-panel-pod').click()
    await expect(page).toHaveURL(new RegExp(`detail=Pod(%2F|/)${NS}(%2F|/)${pod}`), { timeout: 20_000 })
  })
})
