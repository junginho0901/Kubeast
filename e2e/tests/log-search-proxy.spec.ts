import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// A cluster's log store as a Loki Service in it, read through its API server as the person searching
// (log_search_service): on kind the Loki of scripts/kind-logsearch.sh runs in the second cluster (kubeast-b, Kubeast id
// "default") as loki/loki:3100, and `scripts/kind-logsearch.sh proxy-rbac` gives the Read group get on its
// services/proxy there. A Read account searches that cluster through the Service; a grant limited to namespaces,
// which that Role does not bind, is refused; the field is checked when it is saved. Skipped while log search is off
// for that cluster or the Role is not there.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PW = 'E2e-logproxy-pass1!'
const CLUSTER = 'default'
const STORE_CLUSTER = 'kubeast-b'
const SERVICE = 'loki/loki:3100'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

function storeKubectl(args: string): string | null {
  try {
    const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-logproxy-')), 'kubeconfig')
    fs.writeFileSync(kcPath, execSync(`kind get kubeconfig --name ${runKind(STORE_CLUSTER)}`, { encoding: 'utf8' }), { mode: 0o600 })
    return execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  } catch {
    return null
  }
}

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

const patch = (request: APIRequestContext, admin: string, body: object) =>
  request.patch(`/api/v1/clusters/${CLUSTER}`, { headers: bearer(admin), data: body, failOnStatusCode: false })
const metaOf = async (request: APIRequestContext, admin: string) =>
  ((await (await request.get('/api/v1/clusters', { headers: bearer(admin) })).json()).items as { id: string; [k: string]: unknown }[])
    .find((c) => c.id === CLUSTER)
const cleared = { log_search_service: '', log_search_cluster_label: '' }

async function memberWith(request: APIRequestContext, admin: string, grant: object): Promise<{ id: string; token: string }> {
  const email = `e2e-logproxy-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}@kubeast.local`
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
  const created = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E log proxy', email, password: PW, role_id: member.id } })
  expect(created.status()).toBe(201)
  const id = madeUser(String((await created.json()).id), bearer(admin))
  const put = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: grant })
  expect(put.ok(), await put.text()).toBeTruthy()
  return { id, token: await login(request, email, PW) }
}

test.describe('a log store Service read through the API server', () => {
  test.describe.configure({ mode: 'serial' })
  let admin = ''

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    // a refused read is not a cluster with log search off
    const read = await request.get('/api/v1/cluster/features', { headers: bearer(admin) })
    expect(read.status(), await read.text()).toBe(200)
    const features = await read.json()
    test.skip(!features.logSearch?.clusters?.includes(CLUSTER), 'log search is off for cluster default — run scripts/kind-logsearch.sh up')
    test.skip(storeKubectl('-n loki get role kubeast:viewer-proxy -o name') === null, 'no Read Role for the Loki Service in kubeast-b — run scripts/kind-logsearch.sh proxy-rbac')
    const meta = await metaOf(request, admin)
    test.skip(!meta || !!meta.log_search_url, `cluster ${CLUSTER} is not listed or names a store URL, which comes before a Service`)
    // the Loki there holds both clusters' streams (k8s_cluster_name), so the value keeps the search to this one
    const set = await patch(request, admin, { log_search_service: SERVICE, log_search_cluster_label: STORE_CLUSTER })
    expect(set.status(), await set.text()).toBe(200)
  })

  test.afterAll(async ({ request }) => {
    if (admin) await patch(request, admin, cleared)
  })

  test('the status names the Service, and a Read account finds the cluster\'s lines through it', async ({ request }) => {
    test.setTimeout(120_000)
    const status = await (await request.get(`/api/v1/cluster/logsearch/status?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    expect(status).toMatchObject({ available: true, source: 'cluster', via: 'service', endpoint: SERVICE, auth: false })

    const reader = await memberWith(request, admin, { role: 'Read' })
    await expect.poll(async () => {
      const res = await request.get(`/api/v1/namespaces/kube-system/logsearch?cluster=${CLUSTER}&since=15m&limit=20`, { headers: bearer(reader.token) })
      return res.status() === 200 ? ((await res.json()).lines as unknown[]).length : res.status()
    }, { timeout: 60_000, intervals: [3000] }).toBeGreaterThan(0)
  })

  test('a grant limited to namespaces is refused, since the Role binds the Read group only', async ({ request }) => {
    const ns = `e2e-logproxy-${Date.now().toString(36)}`
    const scoped = await memberWith(request, admin, { role: 'Read', namespaces: [ns] })
    const res = await request.get(`/api/v1/namespaces/${ns}/logsearch?cluster=${CLUSTER}&since=5m`, { headers: bearer(scoped.token) })
    expect(res.status()).toBe(403)
    expect(await res.text()).toContain('forbidden')
  })

  test('the field is checked when it is saved: its form, not with a URL, not with credentials', async ({ request }) => {
    const bad = await patch(request, admin, { log_search_service: 'loki:3100' })
    expect(bad.status()).toBe(400)
    expect(await bad.text()).toContain('log_search_service')
    const withURL = await patch(request, admin, { log_search_service: SERVICE, log_search_url: 'http://loki.loki.svc:3100' })
    expect(withURL.status()).toBe(400)
    expect(await withURL.text()).toContain('not both')
    const withAuth = await patch(request, admin, { log_search_service: SERVICE, log_search_auth: { type: 'bearer', token: 'e2e-not-sent' } })
    expect(withAuth.status()).toBe(400)
    expect(await withAuth.text()).toContain('Authorization header')
    const meta = await metaOf(request, admin)
    expect(meta?.log_search_service).toBe(SERVICE)
    expect(meta?.log_search_auth).toBe(false)
  })
})

// Accounts made above are deleted after each test too: a test that times out has its request context ended before
// the end of the describe runs.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
function madeUser(id: string, headers: Record<string, string>): string {
  madeUsers.push({ id, headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
})
