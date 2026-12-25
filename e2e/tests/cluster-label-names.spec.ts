import { isDeepStrictEqual } from 'node:util'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, bearer, dropPerson, makePerson, type Person } from './dashboards-crud-support'
import { runKind } from './kind-names'

// A cluster can name the labels and attributes its collector writes, where they differ from the install's (Admin → Clusters →
// Edit → Label names; Check → Use for this cluster). Cluster "self" gets Promtail-style log names while cluster "default"
// keeps the install's OTLP names (the dev Loki holds both clusters, scripts/kind-logsearch.sh up): a Job's line is then not
// found through "self", the names of each cluster show in the query actually sent, Check finds
// that the store lacks them and offers to take them off again, a name the server would refuse is a 400 with a failure
// audit row, a Read user is refused, and at the start and the end no cluster carries a label_names key.
// It changes cluster "self" and puts it back at the end. It is a heavy test: run it alone, after the other e2e specs.

const OWN = 'self'
const OTHER = 'default'
const NS = 'default'
const URL = `/api/v1/clusters/${OWN}`
const CHECK = `/api/v1/cluster/connection-check?cluster=${OWN}`
const PROMTAIL = { kind: 'loki', namespace: 'namespace', pod: 'pod', container: 'container' }
const GEN = 'ghcr.io/open-telemetry/opentelemetry-collector-contrib/telemetrygen:v0.166.0'

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

const patch = (request: APIRequestContext, token: string, body: object) =>
  request.patch(URL, { headers: bearer(token), data: body, failOnStatusCode: false })
const logqlAll = (request: APIRequestContext, token: string, cluster: string, q: string) =>
  request.get(`/api/v1/cluster/logsearch/query?cluster=${cluster}&q=${encodeURIComponent(q)}&since=1h`, { headers: bearer(token), failOnStatusCode: false })
const clusters = async (request: APIRequestContext, token: string): Promise<Array<Record<string, unknown>>> =>
  (await (await request.get('/api/v1/clusters', { headers: bearer(token) })).json()).items ?? []

type Row = { id: string; state: string; detail: string; suggest?: unknown }
type Answer = { cached: boolean; sections: { id: string; rows: Row[] }[] }
const rowOf = (a: Answer, id: string): Row => {
  const found = a.sections.flatMap((s) => s.rows).find((r) => r.id === id)
  expect(found, `row ${id}`).toBeTruthy()
  return found as Row
}
// the server keeps an answer for 30 seconds, and a saved change of the cluster's names makes the next one new
const check = async (request: APIRequestContext, token: string): Promise<Answer> => {
  const res = await request.get(CHECK, { headers: bearer(token) })
  expect(res.status(), await res.text()).toBe(200)
  return res.json()
}

type Audit = { TargetID?: string; target_id?: string; Result?: string; result?: string; After?: Record<string, unknown>; after?: Record<string, unknown> }
const auditRows = async (request: APIRequestContext, token: string): Promise<Audit[]> =>
  ((await (await request.get('/api/v1/auth/admin/audit-logs?action=admin.cluster.update&limit=20', { headers: bearer(token) })).json()).items ?? []) as Audit[]

test.describe.configure({ mode: 'serial' })

test.describe("a cluster's own label names", () => {
  let admin = ''
  let skip = ''
  let reader: Person | undefined
  const job = `e2e-names-${Date.now().toString(36)}`
  const marker = `${job}-marker`
  const query = `{k8s_container_name="say"} |= "${marker}"`
  // a span of cluster "self" of its own, so the trace test does not lean on what an earlier spec sent within the hour
  const traceJob = `${job}-trace`
  const traceService = `${job}-trace`
  let traceSkip = ''

  // the tests after the hook take up to ~3 min each (a Job's line, two Check reads); a describe-level limit reaches tests only, never a hook
  test.setTimeout(240_000)

  test.beforeAll(async ({ request }) => {
    // the hook's own limit (a hook takes the project timeout, 30 s): the Job line below is polled for up to 120 s, then its span for up to 120 s
    test.setTimeout(300_000)
    admin = await login(request)
    // without the dev log store (scripts/kind-logsearch.sh up) or with LogQL off the spec has nothing to read: say so and skip.
    // 404 is LogQL off or the store not configured; 502/503/504 is a store that does not answer. Any other status (400, 403, 429…) is a failure, not a skip.
    const probe = await logqlAll(request, admin, OWN, '{k8s_container_name="probe"}')
    if ([404, 502, 503, 504].includes(probe.status())) {
      skip = `the dev log store is not up or LogQL is off for ${OWN} (query answered ${probe.status()}); start it with scripts/kind-logsearch.sh up`
      return
    }
    expect(probe.ok(), `LogQL probe answered ${probe.status()}: ${await probe.text()}`).toBeTruthy()
    reader = await makePerson(request, admin, 'names-read', 'Read')
    const yaml = [
      'apiVersion: batch/v1',
      'kind: Job',
      `metadata: {name: ${job}, namespace: ${NS}}`,
      'spec:',
      '  backoffLimit: 0',
      '  ttlSecondsAfterFinished: 900',
      '  template:',
      '    spec:',
      '      restartPolicy: Never',
      '      containers:',
      '        - name: say',
      '          image: docker.io/library/busybox:1.38.0',
      `          command: [sh, -c, "echo ${marker}"]`,
    ].join('\n')
    const create = await request.post(`/api/v1/cluster/resources/yaml/create?cluster=${OWN}`, { headers: bearer(admin), data: { yaml, namespace: NS } })
    expect(create.ok(), await create.text()).toBeTruthy()
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    // whether tracing is on in this run is told from outside the product (E2E_TRACING=1, set by the run script that started scripts/kind-tracing.sh),
    // never from the features answer: with tracing on, a features answer without this cluster is a failure here, not a skip
    if (process.env.E2E_TRACING !== '1') traceSkip = `tracing is not on in this run (E2E_TRACING is not 1), so there is no span to name; start it with scripts/kind-tracing.sh up and set E2E_TRACING=1`
    else {
      expect(features.traceStore?.clusters, `E2E_TRACING=1 but features.traceStore.clusters has no ${OWN}`).toContain(OWN)
      const args = [
        'traces', '--otlp-endpoint', `${runKind('kubeast-b')}-control-plane:31318`, '--otlp-http', '--otlp-insecure', '--service', traceService, '--traces', '2',
        '--otlp-attributes', 'k8s.cluster.name="kubeast"', '--otlp-attributes', `k8s.namespace.name="${NS}"`,
      ]
      const traceYaml = [
        'apiVersion: batch/v1', 'kind: Job', `metadata: {name: ${traceJob}, namespace: ${NS}}`, 'spec:', '  backoffLimit: 0', '  ttlSecondsAfterFinished: 900', '  template:', '    spec:',
        '      restartPolicy: Never', '      containers:',
        '        - name: gen', `          image: ${GEN}`, '          imagePullPolicy: IfNotPresent',
        `          args: [${args.map((a) => JSON.stringify(a)).join(', ')}]`,
      ].join('\n')
      const made = await request.post(`/api/v1/cluster/resources/yaml/create?cluster=${OWN}`, { headers: bearer(admin), data: { yaml: traceYaml, namespace: NS } })
      expect(made.ok(), await made.text()).toBeTruthy()
    }
    await expect.poll(async () => {
      const res = await logqlAll(request, admin, OWN, query)
      return res.ok() ? (await res.json()).lines.length : -1
    }, {
      message: 'the Job line did not come back through LogQL (-1 = the query did not answer 200): this spec needs the dev log store and features.logSearch.logql on; start it with scripts/kind-logsearch.sh up',
      timeout: 120_000,
      intervals: [3000],
    }).toBe(1)
    if (!traceSkip) {
      // Tempo serves new spans to search some 25 s after they come (query_end_cutoff 30 s)
      const traceql = `{ resource.service.name = "${traceService}" }`
      await expect.poll(async () => {
        const res = await request.get(`/api/v1/cluster/traces/search?cluster=${OWN}&q=${encodeURIComponent(traceql)}&since=15m`, { headers: bearer(admin), failOnStatusCode: false })
        return res.ok() ? ((await res.json()).traces ?? []).length : -1
      }, {
        message: 'the span of cluster self did not come back through the trace search (-1 = the search did not answer 200)',
        timeout: 120_000,
        intervals: [5000],
      }).toBeGreaterThanOrEqual(1)
    }
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test.afterAll(async ({ request }) => {
    if (admin && !skip) {
      await patch(request, admin, { label_names: { logs: null, traces: null, profiles: null, metrics: null } })
      await request.delete(`/api/v1/namespaces/${NS}/jobs/${job}?cluster=${OWN}`, { headers: bearer(admin), failOnStatusCode: false })
      await request.delete(`/api/v1/namespaces/${NS}/jobs/${traceJob}?cluster=${OWN}`, { headers: bearer(admin), failOnStatusCode: false })
    }
    await dropPerson(request, admin, reader)
  })

  test('at the start no cluster has the key, and no row of Check has a suggestion', async ({ request }) => {
    for (const c of await clusters(request, admin)) expect(c, String(c.id)).not.toHaveProperty('label_names')
    const answer = await check(request, admin)
    for (const row of answer.sections.flatMap((s) => s.rows).filter((r) => r.state === 'ok')) expect(row, row.id).not.toHaveProperty('suggest')
  })

  test("names for logs are used for that cluster only: the line is not found there, and the other cluster keeps the install's names", async ({ request }) => {
    const res = await patch(request, admin, { label_names: { logs: PROMTAIL } })
    expect(res.status(), await res.text()).toBe(200)
    expect((await res.json()).label_names).toEqual({ logs: PROMTAIL })

    const rows = await auditRows(request, admin)
    const row = rows.find((r) => (r.TargetID ?? r.target_id) === OWN && isDeepStrictEqual((r.After ?? r.after)?.label_names, { logs: PROMTAIL }))
    expect(row, 'an audit row with the names saved').toBeTruthy()

    // the other servers take the names within 5 seconds (10 s with the answer on its way)
    await expect.poll(async () => {
      const own = await logqlAll(request, admin, OWN, query)
      if (!own.ok()) return `status ${own.status()}`
      const body = await own.json()
      return body.lines.length === 0 ? body.effectiveQuery : `${body.lines.length} lines`
    }, { timeout: 10_000, intervals: [1000] }).toBe(`{k8s_cluster_name="kubeast", namespace=~".+", k8s_container_name="say"} |= "${marker}"`)

    const other = await logqlAll(request, admin, OTHER, query)
    expect(other.status(), await other.text()).toBe(200)
    expect((await other.json()).effectiveQuery).toBe(`{k8s_cluster_name="kubeast-b", k8s_namespace_name=~".+", k8s_container_name="say"} |= "${marker}"`)
  })

  test('Check finds that the store lacks the names and Use for this cluster takes them off, and the line is found again', async ({ page, request }) => {
    const answer = await check(request, admin)
    const labels = rowOf(answer, 'log_labels')
    expect(labels.state, labels.detail).toBe('warn')
    expect(labels.suggest).toEqual({ logs: null })

    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`check-cluster-${OWN}`).click(ACT)
    const window = page.getByTestId('cluster-check')
    await expect(window.getByTestId('check-row-log_labels')).toHaveAttribute('data-state', 'warn', ACT)
    await window.getByTestId('check-suggest-use-log_labels').click(ACT)
    await expect(window.getByTestId('check-suggest-names-log_labels')).toHaveText("Clear this cluster's names for Logs", ACT)
    await window.getByTestId('check-suggest-confirm-log_labels').click(ACT)
    await expect(window.getByTestId('check-suggest-status-log_labels')).toHaveText('Saved. Checking again in 5 seconds.', ACT)
    // the window asks again by itself, past the 30 seconds Run again waits
    await expect(window.getByTestId('check-row-log_labels')).toHaveAttribute('data-state', 'ok', { timeout: 30_000 })

    await expect.poll(async () => {
      const res = await logqlAll(request, admin, OWN, query)
      return res.ok() ? (await res.json()).lines.length : -1
    }, { timeout: 30_000, intervals: [2000] }).toBe(1)
    for (const c of await clusters(request, admin)) expect(c, String(c.id)).not.toHaveProperty('label_names')
  })

  test('a name the server would refuse is a 400 with a failure row, and a Read user cannot change names', async ({ request }) => {
    const refused = await patch(request, admin, { label_names: { logs: { kind: 'loki', namespace: 'ns"}' } } })
    expect(refused.status()).toBe(400)
    expect(await refused.text()).toContain('label_names.logs.namespace')
    const rows = await auditRows(request, admin)
    const failed = rows.find((r) => (r.TargetID ?? r.target_id) === OWN && JSON.stringify((r.After ?? r.after)?.label_names) === '"refused"')
    expect(failed, 'a failure row of the refused names').toBeTruthy()
    expect(String(failed?.Result ?? failed?.result)).toBe('failure')
    for (const c of await clusters(request, admin)) expect(c, String(c.id)).not.toHaveProperty('label_names')

    const forbidden = await patch(request, reader!.token, { label_names: { logs: PROMTAIL } })
    expect(forbidden.status()).toBe(403)
  })

  test('names for traces: Check finds the attribute missing and the button takes the names off', async ({ page, request }) => {
    test.skip(!!traceSkip, traceSkip)
    const res = await patch(request, admin, { label_names: { traces: { namespace: 'namespace' } } })
    expect(res.status(), await res.text()).toBe(200)
    await expect.poll(async () => rowOf(await check(request, admin), 'trace_attributes').state, { timeout: 40_000, intervals: [3000] }).toBe('warn')
    expect(rowOf(await check(request, admin), 'trace_attributes').suggest).toEqual({ traces: null })

    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`check-cluster-${OWN}`).click(ACT)
    const window = page.getByTestId('cluster-check')
    await expect(window.getByTestId('check-row-trace_attributes')).toHaveAttribute('data-state', 'warn', ACT)
    await window.getByTestId('check-suggest-use-trace_attributes').click(ACT)
    await window.getByTestId('check-suggest-confirm-trace_attributes').click(ACT)
    await expect(window.getByTestId('check-suggest-status-trace_attributes')).toHaveText('Saved. Checking again in 5 seconds.', ACT)
    await expect(window.getByTestId('check-row-trace_attributes')).toHaveAttribute('data-state', 'ok', { timeout: 30_000 })
  })

  test('the Edit window saves names and Clear takes them off', async ({ page, request }) => {
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`edit-cluster-${OWN}`).click(ACT)
    const dialog = page.getByTestId('edit-cluster-dialog')
    await dialog.getByTestId('edit-labelnames-toggle').click(ACT)
    await dialog.getByTestId('edit-labelnames-metrics-cluster').fill('k8s_cluster_name', ACT)
    await dialog.getByTestId('edit-submit').click(ACT)
    await expect(dialog).toBeHidden(ACT)
    expect((await clusters(request, admin)).find((c) => c.id === OWN)?.label_names).toEqual({ metrics: { cluster: 'k8s_cluster_name' } })

    await page.getByTestId(`edit-cluster-${OWN}`).click(ACT)
    await dialog.getByTestId('edit-labelnames-metrics-clear').click(ACT)
    await dialog.getByTestId('edit-submit').click(ACT)
    await expect(dialog).toBeHidden(ACT)
    expect((await clusters(request, admin)).find((c) => c.id === OWN)).not.toHaveProperty('label_names')
  })

  test('at the end every cluster is without names again', async ({ request }) => {
    const res = await patch(request, admin, { label_names: { logs: null, traces: null, profiles: null, metrics: null } })
    expect(res.status(), await res.text()).toBe(200)
    for (const c of await clusters(request, admin)) expect(c, String(c.id)).not.toHaveProperty('label_names')
  })
})
