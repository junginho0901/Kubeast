import { test, expect, type APIRequestContext } from '@playwright/test'
import { SESSION_COOKIE, sessionToken } from './session-token'

// Multi-cluster cluster CRUD API — step 07.
//
// Codifies the register → list → test → delete flow plus validate-rejection,
// deployment-mode, and the cluster-switch audit endpoint. The cluster
// management *UI* arrives in step 11; this spec is API-level so the later JWT /
// per-cluster-RBAC changes (steps 06/08) regress against the contract here.
//
// This spec exercises the API-client path: it logs in via the API and passes
// an explicit Bearer token (no CSRF header needed). The project's storageState
// (the browser's session cookie, which the API accepts too) is dropped so the
// "without a token" case really is unauthenticated.
test.use({ storageState: { cookies: [], origins: [] } })
//
// The spec asks for a second "self" cluster, which is refused; beforeAll and
// afterAll still delete one an older build let through. Like the rest of the
// suite it runs serially (workers: 1) against the live kind gateway.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''

const TEST_DISPLAY_NAME = 'E2E Self Probe'
const TEST_ID = 'e2e-self-probe' // Slugify(TEST_DISPLAY_NAME)

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', {
    data: { email: EMAIL, password: PASSWORD },
  })
  expect(
    res.ok(),
    'admin login should succeed — set E2E_USER_EMAIL / E2E_USER_PASSWORD',
  ).toBeTruthy()
  return sessionToken(res)
}

test.describe('multi-cluster — cluster CRUD API (step 07)', () => {
  let token = ''
  let auth: Record<string, string>

  test.beforeAll(async ({ request }) => {
    token = await login(request)
    auth = { Authorization: `Bearer ${token}` }
    // Remove any leftover from a previously aborted run.
    await request.delete(`/api/v1/clusters/${TEST_ID}`, {
      headers: auth,
      failOnStatusCode: false,
    })
  })

  test.afterAll(async ({ request }) => {
    await request.delete(`/api/v1/clusters/${TEST_ID}`, {
      headers: { Authorization: `Bearer ${token}` },
      failOnStatusCode: false,
    })
  })

  test('GET /clusters — 401 without a token', async ({ request }) => {
    const res = await request.get('/api/v1/clusters', { failOnStatusCode: false })
    expect(res.status()).toBe(401)
  })

  test('GET /clusters — admin sees a non-empty registry', async ({ request }) => {
    const res = await request.get('/api/v1/clusters', { headers: auth })
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(Array.isArray(body.items)).toBeTruthy()
    // The verification cluster (registered via Setup) should be present once the
    // app is configured. Don't pin the id in case it was renamed — just expect
    // the registry to be non-empty.
    expect(body.items.length).toBeGreaterThan(0)
  })

  test('GET /system/deployment-mode — k8s | docker', async ({ request }) => {
    const res = await request.get('/api/v1/system/deployment-mode', { headers: auth })
    expect(res.status()).toBe(200)
    expect(['k8s', 'docker']).toContain((await res.json()).mode)
  })

  test('POST /clusters/validate — bad kubeconfig rejected (400)', async ({ request }) => {
    const res = await request.post('/api/v1/clusters/validate', {
      headers: auth,
      data: { mode: 'external', kubeconfig: 'not valid yaml ::: [' },
      failOnStatusCode: false,
    })
    expect(res.status()).toBe(400)
  })

  test('the cluster Kubeast runs in is registered once: a second self cluster is refused, the first is tested', async ({ request }) => {
    const items = async () => (await (await request.get('/api/v1/clusters', { headers: auth })).json()).items as { id: string; is_self_cluster: boolean }[]
    const before = await items()
    const self = before.find((c) => c.is_self_cluster)
    expect(self, 'the dev registry holds the kind cluster itself in-cluster').toBeTruthy()

    // another name for it: the same cluster, refused with the name it has
    const reg = await request.post('/api/v1/clusters', {
      headers: auth,
      data: { mode: 'self', display_name: TEST_DISPLAY_NAME },
      failOnStatusCode: false,
    })
    expect(reg.status()).toBe(409)
    expect((await reg.json()).detail).toBe(`This cluster is already registered as '${self!.id}'.`)

    // its own name: the id is taken
    const dup = await request.post('/api/v1/clusters', {
      headers: auth,
      data: { mode: 'self', display_name: self!.id },
      failOnStatusCode: false,
    })
    expect(dup.status()).toBe(409)

    // the list is as it was
    expect((await items()).map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort())

    // test connection — the self cluster reachable via the ServiceAccount
    const probe = await request.post(`/api/v1/clusters/${self!.id}/test`, { headers: auth })
    expect(probe.status()).toBe(200)
    expect((await probe.json()).healthy).toBe(true)
  })

  test('POST /audit/cluster-switch — 204 for an authed user', async ({ request }) => {
    const res = await request.post('/api/v1/audit/cluster-switch', {
      headers: auth,
      data: { previous_cluster: 'default', new_cluster: 'default' },
      failOnStatusCode: false,
    })
    expect(res.status()).toBe(204)
  })
})

test.describe('helm per-cluster (step 04b)', () => {
  let auth: Record<string, string>

  test.beforeAll(async ({ request }) => {
    auth = { Authorization: `Bearer ${await login(request)}` }
  })

  // Before 04b the Helm SDK was pinned to the legacy /app/kubeconfig.yaml file
  // path; with the multi-cluster reset flow that secret is gone, so helm 500'd
  // ("cluster unreachable"). 04b routes the Helm getter through the per-cluster
  // bundle (RESTConfigFor(ctx) → cluster-kubeconfig-<id>), so it now targets the
  // registered cluster like every other resource. This is the regression guard.
  test('GET /helm/releases?cluster=default — 200 (not the legacy 500)', async ({ request }) => {
    const res = await request.get('/api/v1/helm/releases?cluster=default', {
      headers: auth,
      failOnStatusCode: false,
    })
    expect(res.status(), 'helm must reach the registered cluster, not a missing file').toBe(200)
    expect(Array.isArray((await res.json()).items)).toBeTruthy()
  })

  test('helm release set without ?cluster= is the registry default cluster\'s', async ({ request }) => {
    const current = (await (await request.get('/api/v1/cluster/current', { headers: auth })).json()).id as string
    expect(current, 'the registry default cluster').toBeTruthy()
    const withParam = await request.get(`/api/v1/helm/releases?cluster=${current}`, { headers: auth })
    const noParam = await request.get('/api/v1/helm/releases', { headers: auth })
    expect(withParam.status()).toBe(200)
    expect(noParam.status()).toBe(200)
    const names = (b: { items: { name: string }[] }) => b.items.map((r) => r.name).sort()
    // Absent ?cluster= is the registry default (not a cluster that is merely called "default").
    expect(names(await noParam.json())).toEqual(names(await withParam.json()))
  })
})

// Decodes a JWT payload segment without verifying the signature (test-only).
function decodeJwtPayload(token: string): Record<string, unknown> {
  const seg = token.split('.')[1]
  const json = Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
  return JSON.parse(json)
}

test.describe('per-cluster JWT permission matrix (step 06)', () => {
  test('login token carries a permissions MAP (not the legacy array); admin holds "*"', async ({
    request,
  }) => {
    const res = await request.post('/api/v1/auth/login', {
      data: { email: EMAIL, password: PASSWORD },
    })
    expect(res.ok()).toBeTruthy()
    const token = sessionToken(res)

    const claims = decodeJwtPayload(token)
    const perms = claims.permissions
    // Per-cluster matrix form, never the old flat array.
    expect(Array.isArray(perms)).toBe(false)
    expect(typeof perms).toBe('object')
    expect(perms).not.toBeNull()
    // The e2e user is admin → global superuser → "*" entry grants everything.
    expect((perms as Record<string, string[]>)['*']).toContain('*')
  })
})

test.describe('per-cluster RBAC enforcement (step 08)', () => {
  // Full deny-by-default → grant → enforce loop on a throwaway non-admin user.
  // The user starts with the global "Read" role but NO per-cluster grant, so
  // their JWT matrix is empty and every gated resource is refused. Granting a
  // role on a cluster (admin.users.update) adds that cluster to the matrix on
  // the user's next login, which the k8s handlers (requirePermissionForCluster)
  // then honor. Self-cleaning.
  let auth: Record<string, string>
  let userId = ''
  const email = `e2e-rbac-${Date.now()}@kubeast.local`
  const password = 'e2e-rbac-api-throwaway'

  async function userToken(request: APIRequestContext): Promise<string> {
    const res = await request.post('/api/v1/auth/login', { data: { email, password } })
    expect(res.ok(), 'throwaway user login should succeed').toBeTruthy()
    return sessionToken(res)
  }

  test.beforeAll(async ({ request }) => {
    auth = { Authorization: `Bearer ${await login(request)}` }
    const res = await request.post('/api/v1/auth/admin/users', {
      headers: auth,
      data: { name: 'E2E RBAC', email, password },
      failOnStatusCode: false,
    })
    expect(res.status(), 'create throwaway user (defaults to Read role)').toBe(201)
    userId = (await res.json()).id
    expect(userId).toBeTruthy()
  })

  test.afterAll(async ({ request }) => {
    if (!userId) return
    await request.delete(`/api/v1/auth/admin/users/${userId}/cluster-roles/default`, {
      headers: auth,
      failOnStatusCode: false,
    })
    await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: auth, failOnStatusCode: false })
  })

  test('new non-admin token carries an empty matrix (no grants)', async ({ request }) => {
    const perms = decodeJwtPayload(await userToken(request)).permissions as Record<string, string[]>
    expect(perms['*']).toBeUndefined() // not a global admin
    expect(perms['default']).toBeUndefined() // no per-cluster grant yet
  })

  // The probe is the namespace list: a Read grant maps to the cluster's viewer
  // group, which can list namespaces but not the Secrets Helm keeps its releases
  // in, so the Helm list is a cluster-RBAC 403 for a viewer regardless of the grant.
  test('deny-by-default: no grant → gated resource 403', async ({ request }) => {
    const res = await request.get('/api/v1/namespaces?cluster=default', {
      headers: { Authorization: `Bearer ${await userToken(request)}` },
      failOnStatusCode: false,
    })
    expect(res.status(), 'no cluster grant → forbidden').toBe(403)
  })

  test('grant → GET reflects it; re-login → enforcement allows; accessibleOnly lists it', async ({
    request,
  }) => {
    const put = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/default`, {
      headers: auth,
      data: { role: 'Read' },
    })
    expect(put.status()).toBe(200)

    const get = await request.get(`/api/v1/auth/admin/users/${userId}/cluster-roles`, { headers: auth })
    expect(await get.json()).toMatchObject({ default: 'Read' })

    // Grants apply on the NEXT token issuance.
    const me = await (await request.get('/api/v1/auth/me', { headers: { Authorization: `Bearer ${await userToken(request)}` } })).json()
    expect(me.permissions_matrix['default']).toContain('resource.helm.read')

    const userHdr = { Authorization: `Bearer ${await userToken(request)}` }
    const allowed = await request.get('/api/v1/namespaces?cluster=default', {
      headers: userHdr,
      failOnStatusCode: false,
    })
    expect(allowed.status(), 'granted cluster → allowed').toBe(200)

    // accessibleOnly returns only the clusters the user can reach.
    const acc = await request.get('/api/v1/clusters?accessibleOnly=true', { headers: userHdr })
    const ids = (await acc.json()).items.map((c: { id: string }) => c.id)
    expect(ids).toContain('default')
  })

  test('revoke → GET empty + repeat delete 404', async ({ request }) => {
    const del = await request.delete(`/api/v1/auth/admin/users/${userId}/cluster-roles/default`, {
      headers: auth,
    })
    expect(del.status()).toBe(204)
    const get = await request.get(`/api/v1/auth/admin/users/${userId}/cluster-roles`, { headers: auth })
    expect(await get.json()).toEqual({})
    const again = await request.delete(`/api/v1/auth/admin/users/${userId}/cluster-roles/default`, {
      headers: auth,
      failOnStatusCode: false,
    })
    expect(again.status()).toBe(404)
  })

  // True per-cluster isolation (needs the 2nd 'self' cluster from auth.setup):
  // a grant on one cluster does NOT leak to another.
  test('isolation: granted default only → default 200 but self 403', async ({ request }) => {
    await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/default`, {
      headers: auth,
      data: { role: 'Read' },
    })
    const userHdr = { Authorization: `Bearer ${await userToken(request)}` }

    const onDefault = await request.get('/api/v1/namespaces?cluster=default', {
      headers: userHdr,
      failOnStatusCode: false,
    })
    expect(onDefault.status(), 'granted cluster → allowed').toBe(200)

    const onSelf = await request.get('/api/v1/namespaces?cluster=self', {
      headers: userHdr,
      failOnStatusCode: false,
    })
    expect(onSelf.status(), 'ungranted cluster → forbidden (no leak)').toBe(403)

    const acc = await request.get('/api/v1/clusters?accessibleOnly=true', { headers: userHdr })
    const ids = (await acc.json()).items.map((c: { id: string }) => c.id)
    expect(ids).toContain('default')
    expect(ids).not.toContain('self')

    // cleanup the grant (afterAll also deletes the user)
    await request.delete(`/api/v1/auth/admin/users/${userId}/cluster-roles/default`, {
      headers: auth,
      failOnStatusCode: false,
    })
  })
})

test.describe('one role on several clusters (sign-in token size)', () => {
  // A Read grant on every registered cluster: the token stays under the 4 KB a browser keeps in a cookie (a list per
  // cluster passed it at two clusters — re-re-QA 2026-10-22; past what it can hold the services read the grants from
  // the token-version answer), and every cluster still gets the Read permissions.
  test('Read on every cluster signs in, by API and in the browser', async ({ request, browser }) => {
    const auth = { Authorization: `Bearer ${await login(request)}`, 'X-Requested-With': 'XMLHttpRequest' }
    const ids = (((await (await request.get('/api/v1/clusters', { headers: auth })).json()).items ?? []) as { id: string }[]).map((c) => c.id)
    test.skip(ids.length < 2, 'needs two registered clusters')
    const email = `e2e-multi-read-${Date.now()}@kubeast.local`
    const password = 'e2e-multi-read-throwaway'
    const created = await request.post('/api/v1/auth/admin/users', { headers: auth, data: { name: 'E2E multi read', email, password } })
    expect(created.status()).toBe(201)
    const userId = madeUser((await created.json()).id as string, auth)
    try {
      for (const id of ids) {
        expect((await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/${id}`, { headers: auth, data: { role: 'Read' } })).ok()).toBeTruthy()
      }
      const res = await request.post('/api/v1/auth/login', { data: { email, password } })
      expect(res.status(), 'sign-in through the gateway').toBe(200)
      const token = sessionToken(res)
      expect(token.length).toBeLessThan(3800)
      const me = await (await request.get('/api/v1/auth/me', { headers: { Authorization: `Bearer ${token}` } })).json()
      for (const id of ids) expect(me.permissions_matrix?.[id], id).toContain('resource.*.read')
      // k8s-service, which reads the token itself, lets the person through its read gate on the second cluster too (a
      // refusal that names the missing permission is the gate's; the cluster's own is another)
      const second = await request.get(`/api/v1/namespaces?cluster=${ids[1]}`, { headers: { Authorization: `Bearer ${token}` }, failOnStatusCode: false })
      // (both of k8s-service's own refusals, the read gate's and the cluster middleware's "no access to cluster", and only
      // the cluster's own answer, 200 or 403, counts as past the gate: a 401 or 500 is not)
      expect(await second.text(), `the read gate on ${ids[1]}`).not.toMatch(/requires [a-z.*]+ permission in cluster|no access to cluster/)
      expect([200, 403], `the status on ${ids[1]}`).toContain(second.status())

      const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
      const page = await ctx.newPage()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').fill(email)
      await page.locator('input[type="password"]').fill(password)
      await page.locator('button[type="submit"]').first().click()
      await expect(page.locator('input[autocomplete="email"]')).toHaveCount(0, { timeout: 20_000 })
      expect((await ctx.cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(true)
      await ctx.close()
    } finally {
      await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: auth, failOnStatusCode: false })
    }
  })
})

// Accounts made by the tests above are deleted after each test as well: a test that times out has its request context
// ended before its own finally runs, so the delete there never reaches the server. A second delete answers 404.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
function madeUser<T>(id: T, headers: Record<string, string>): T {
  madeUsers.push({ id: String(id), headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
})
