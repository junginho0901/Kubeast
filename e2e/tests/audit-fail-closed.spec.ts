import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { sessionToken } from './session-token'

// The audit database is a precondition for sensitive actions (AUDIT_FAIL_CLOSED,
// default on): while Postgres cannot store the row, a Secret reveal, a pod log
// read, a create and a delete are refused with 503 "audit unavailable" and
// nothing happens on the cluster; lists keep working. When Postgres is back the
// same calls succeed and the reveal is recorded. The outage is real: the dev
// cluster's postgres Deployment is scaled to 0 and back with kubectl.
//
// The admin token is used once before the outage so k8s-service has its
// token-version cached (that check is fail-closed too, with a stale window
// longer than this test).
//
// With Postgres back, a pod whose last audit check failed less than 30 s before
// refuses its next audited request at once and checks in the background
// (docs/audit-log-plan.md D4). With two replicas the poll can reach one pod and
// the next call the other, so each call is sent again while it gets 503, and the
// specs after this one start once every pod is past that window.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_CLUSTER || 'self'
const NS = 'default'
const KUBEAST_NS = process.env.E2E_KUBEAST_NAMESPACE || 'kubeast'
const PG_DEPLOY = process.env.E2E_POSTGRES_DEPLOYMENT || 'postgres'
const STAMP = Date.now().toString(36)
const SECRET = `audit-closed-${STAMP}`
const CONFIGMAP = `audit-closed-cm-${STAMP}`

const LOCAL_KUBECONFIG = path.resolve(__dirname, '../../.kubeconfig-kind')
const KUBECONFIG = process.env.KUBECONFIG || (fs.existsSync(LOCAL_KUBECONFIG) ? LOCAL_KUBECONFIG : '')
function kubectl(args: string[], input?: string): string {
  if (!KUBECONFIG) throw new Error('KUBECONFIG is unset and .kubeconfig-kind is missing: refusing to run kubectl against the default kubeconfig')
  return execFileSync('kubectl', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, KUBECONFIG } })
}

async function adminToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD } })
  expect(res.ok(), 'admin login should succeed — set E2E_USER_EMAIL / E2E_USER_PASSWORD').toBeTruthy()
  return sessionToken(res)
}

const secretYamlUrl = `/api/v1/cluster/namespaces/${NS}/secrets/${SECRET}/yaml?cluster=${CLUSTER}`
const configMapYaml = `apiVersion: v1
kind: ConfigMap
metadata:
  name: ${CONFIGMAP}
  namespace: ${NS}
data:
  k: v
`

// Serial: the second test needs the outage of the first. A stopped Postgres
// takes up to its termination grace period to go away, hence the long budget.
test.describe.configure({ mode: 'serial', timeout: 240_000 })

// The 30 s a failed answer is refused without a check, and 10 s for a check or a
// write that was under way when Postgres came back (a ping and a probe of 2 s
// each, a connection attempt of 5 s).
const RECOVERY_MS = 40_000
let stoppedAt = 0
let backAt = 0

// Stop Postgres: scale to 0 so it stays down, and kill the running pod at once
// so the outage starts now rather than after the grace period.
function stopPostgres() {
  stoppedAt = Date.now()
  kubectl(['-n', KUBEAST_NS, 'scale', `deploy/${PG_DEPLOY}`, '--replicas=0'])
  kubectl(['-n', KUBEAST_NS, 'delete', 'pod', '-l', `app=${PG_DEPLOY}`, '--grace-period=0', '--force', '--ignore-not-found', '--wait=false'])
}

function startPostgres() {
  kubectl(['-n', KUBEAST_NS, 'scale', `deploy/${PG_DEPLOY}`, '--replicas=1'])
  kubectl(['-n', KUBEAST_NS, 'rollout', 'status', `deploy/${PG_DEPLOY}`, '--timeout=120s'])
  if (stoppedAt > backAt) backAt = Date.now()
}

// A call sent again while it gets 503, within the window a pod keeps a failed answer.
async function onceAuditTakesIt(call: () => Promise<APIResponse>): Promise<APIResponse> {
  let res!: APIResponse
  await expect.poll(async () => (res = await call()).status(), { timeout: RECOVERY_MS, intervals: [1000] }).not.toBe(503)
  return res
}

test.describe('audit database down: sensitive actions are refused, reads continue', () => {
  let headers: Record<string, string> = {}
  let logPod = ''

  test.beforeAll(async ({ request }) => {
    headers = { Authorization: `Bearer ${await adminToken(request)}` }
    kubectl(['-n', NS, 'create', 'secret', 'generic', SECRET, `--from-literal=password=p-${STAMP}`])
    logPod = kubectl(['-n', KUBEAST_NS, 'get', 'pods', '-l', 'app=redis', '-o', 'jsonpath={.items[0].metadata.name}']).trim()
    expect(logPod, 'a redis pod to read logs from').not.toBe('')
    // Baseline + token-version cache warm-up: the reveal works with the database up.
    const warm = await request.get(secretYamlUrl, { headers })
    expect(warm.status(), await warm.text()).toBe(200)
  })

  test.afterAll(async () => {
    // a hook gets the project's 30 s; the rollout takes up to 120 s and the window 40 s
    test.setTimeout(180_000)
    // Bring the database back whatever happened, then clean up.
    try { startPostgres() } catch {}
    try { kubectl(['-n', NS, 'delete', 'secret', SECRET, '--ignore-not-found']) } catch {}
    try { kubectl(['-n', NS, 'delete', 'configmap', CONFIGMAP, '--ignore-not-found']) } catch {}
    // A pod no call reached since the outage would refuse the next spec's first audited request
    if (backAt) await new Promise((r) => setTimeout(r, Math.max(0, backAt + RECOVERY_MS - Date.now())))
  })

  test('with Postgres gone: reveal, logs, create and delete answer 503; lists still work', async ({ request }) => {
    stopPostgres()
    // The pool's connections die with the pod; the gate sees it on its next ping.
    await expect.poll(async () => (await request.get(secretYamlUrl, { headers })).status(), {
      timeout: 120_000, intervals: [1000],
    }).toBe(503)
    const refused = await request.get(secretYamlUrl, { headers })
    expect((await refused.json()).detail).toMatch(/^audit unavailable/)

    const list = await request.get(`/api/v1/cluster/namespaces?cluster=${CLUSTER}`, { headers })
    expect(list.status(), await list.text()).toBe(200)
    const pods = await request.get(`/api/v1/cluster/namespaces/${KUBEAST_NS}/pods?cluster=${CLUSTER}`, { headers })
    expect(pods.status(), await pods.text()).toBe(200)

    const logs = await request.get(`/api/v1/cluster/namespaces/${KUBEAST_NS}/pods/${logPod}/logs?cluster=${CLUSTER}&tail_lines=5`, { headers })
    expect(logs.status(), await logs.text()).toBe(503)

    const describe = await request.get(`/api/v1/cluster/resources/describe?cluster=${CLUSTER}&resource_type=secrets&namespace=${NS}&resource_name=${SECRET}`, { headers })
    expect(describe.status(), await describe.text()).toBe(503)

    const create = await request.post(`/api/v1/cluster/resources/yaml/create?cluster=${CLUSTER}`, { headers, data: { yaml: configMapYaml, namespace: NS } })
    expect(create.status(), await create.text()).toBe(503)
    expect((await create.json()).detail).toMatch(/^audit unavailable/)
    expect(() => kubectl(['-n', NS, 'get', 'configmap', CONFIGMAP])).toThrow()

    const del = await request.delete(`/api/v1/cluster/namespaces/${NS}/secrets/${SECRET}?cluster=${CLUSTER}`, { headers })
    expect(del.status(), await del.text()).toBe(503)
    expect(kubectl(['-n', NS, 'get', 'secret', SECRET, '-o', 'name']).trim()).toBe(`secret/${SECRET}`)
  })

  test('with Postgres back: the same calls succeed and the reveal is recorded', async ({ request }) => {
    startPostgres()
    await expect.poll(async () => (await request.get(secretYamlUrl, { headers })).status(), {
      timeout: 120_000, intervals: [1000],
    }).toBe(200)

    const logs = await onceAuditTakesIt(() => request.get(`/api/v1/cluster/namespaces/${KUBEAST_NS}/pods/${logPod}/logs?cluster=${CLUSTER}&tail_lines=5`, { headers }))
    expect(logs.status(), await logs.text()).toBe(200)

    // a 503 is answered before the handler runs, so nothing was created by a refused try
    const create = await onceAuditTakesIt(() => request.post(`/api/v1/cluster/resources/yaml/create?cluster=${CLUSTER}`, { headers, data: { yaml: configMapYaml, namespace: NS } }))
    expect(create.status(), await create.text()).toBe(200)
    expect(kubectl(['-n', NS, 'get', 'configmap', CONFIGMAP, '-o', 'name']).trim()).toBe(`configmap/${CONFIGMAP}`)

    // The reveal that the poll above made is in the database (auth-service reads it).
    await expect.poll(async () => {
      const audit = await request.get(`/api/v1/auth/admin/audit-logs?action=k8s.secret.reveal&limit=50`, { headers })
      if (!audit.ok()) return 'audit list ' + audit.status()
      const items = ((await audit.json()).items || []) as any[]
      return items.some((e) => e.TargetID === SECRET && e.Result === 'success') ? 'recorded' : 'missing'
    }, { timeout: 30_000, intervals: [1000] }).toBe('recorded')
  })
})
