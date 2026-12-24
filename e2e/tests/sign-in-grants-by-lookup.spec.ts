import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// A person whose grants do not fit the 4 KB a browser keeps of a cookie still signs in: the sign-in token then holds none
// of them (the claim `gl`, which is all this spec reads of the token: its presence, never a value) and every service takes
// them from auth-service's token-version answer. The grants here are as many as the catalog has (a custom role naming each
// key of it, on a cluster the install has). Fifty clusters, which the size tests of auth-service hold, cannot be
// registered here: a cluster must answer to be registered.
//
// What the person holds is read through the services, not from the token: /auth/me (which a marked token has from
// auth-service itself), and k8s-service, whose read gate answers from the grants it took from the lookup — a refusal that
// names the missing permission is the gate's, and one that does not is the cluster's own, so the gate's answer is the
// proof. Not run by the builder (type-checked only).

test.use({ storageState: { cookies: [], origins: [] } })

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = 'default'
const PW = 'E2e-grants-by-lookup1!'
// Both refusals are k8s-service's own, made from the grants it took from the lookup: the read gate (handler.go) for a cluster
// the person reaches without the permission, and the cluster middleware (cluster_middleware.go) for one they do not reach at all.
const GATE = /requires [a-z.*]+ permission in cluster|no access to cluster/
const stamp = () => Date.now().toString(36)
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return sessionToken(res)
}

// the claim `gl` only: whether the token holds its grants, never what they are
function holdsNoGrants(token: string): boolean {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>
  return claims.gl === 1
}

// k8s-service's answer to a list on CLUSTER: what its read gate said, from the grants it took from the lookup
async function gate(request: APIRequestContext, token: string): Promise<{ status: number; refusedByTheGate: boolean }> {
  const res = await request.get(`/api/v1/namespaces?cluster=${CLUSTER}`, { headers: { Authorization: `Bearer ${token}` }, failOnStatusCode: false })
  return { status: res.status(), refusedByTheGate: GATE.test(await res.text()) }
}

async function createUser(request: APIRequestContext, admin: string, email: string, roleId: number): Promise<string> {
  const created = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E grants', email, password: PW, role_id: roleId } })
  expect(created.status(), `user: ${await created.text()}`).toBe(201)
  return (await created.json()).id as string
}

test('a person holding every key of the catalog signs in with a token that holds none, and every service reads what they hold', async ({ request }) => {
  test.setTimeout(180_000)
  const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
  const catalog = (await (await request.get('/api/v1/auth/permissions', { headers: bearer(admin) })).json()) as Array<{ permissions: Array<{ key: string }> }>
  // the keys a cluster grant can carry: the admin pages' keys are global and stay with the account role
  const keys = catalog.flatMap((c) => c.permissions.map((p) => p.key)).filter((k) => !k.startsWith('admin.'))
  expect(keys.length, 'the catalog has many keys').toBeGreaterThan(100)

  const stampNow = stamp()
  const everything = `e2e-everything-${stampNow}`
  const little = `e2e-little-${stampNow}`
  const madeEverything = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: everything, permissions: keys } })
  expect(madeEverything.status(), `role: ${await madeEverything.text()}`).toBe(201)
  const everythingId = (await madeEverything.json()).id as number
  const madeLittle = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: little, permissions: ['menu.dashboard'] } })
  expect(madeLittle.status(), `role: ${await madeLittle.text()}`).toBe(201)
  const littleId = (await madeLittle.json()).id as number

  const roles = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const member = (Array.isArray(roles) ? roles : roles.roles || roles.items || []).find((r: { name: string }) => r.name === 'Member')
  const users: string[] = []
  try {
    const bigEmail = `e2e-grants-big-${stampNow}@example.com`
    const smallEmail = `e2e-grants-small-${stampNow}@example.com`
    const big = await createUser(request, admin, bigEmail, member.id)
    users.push(big)
    const small = await createUser(request, admin, smallEmail, member.id)
    users.push(small)
    for (const [id, role] of [[big, everything], [small, little]]) {
      const put = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: { role } })
      expect(put.status(), `grant: ${await put.text()}`).toBe(200)
    }

    const token = await login(request, bigEmail, PW)
    expect(token.length, 'the sign-in token stays under what a cookie keeps').toBeLessThan(3800)
    expect(holdsNoGrants(token), 'the token holds none of its grants (gl)').toBe(true)
    const littleToken = await login(request, smallEmail, PW)
    expect(holdsNoGrants(littleToken), 'a person whose grants fit keeps them in the token').toBe(false)

    // auth-service reads the grants itself for a marked token
    const me = await (await request.get('/api/v1/auth/me', { headers: bearer(token) })).json()
    expect(Object.keys(me.permissions_matrix)).toEqual([CLUSTER])
    expect(me.permissions_matrix[CLUSTER].length).toBe(keys.length)
    expect(me.cluster_roles).toEqual({ [CLUSTER]: everything })

    // another service takes them from the lookup: the read gate lets the person through and stops the one who holds less
    const held = await gate(request, token)
    expect(held.refusedByTheGate, `k8s-service's read gate refused a person who holds every key: ${held.status}`).toBe(false)
    expect([200, 403], 'past the gate, the cluster answers').toContain(held.status)
    const lacking = await gate(request, littleToken)
    expect(lacking.status).toBe(403)
    const lackingText = await request.get(`/api/v1/namespaces?cluster=${CLUSTER}`, { headers: { Authorization: `Bearer ${littleToken}` }, failOnStatusCode: false })
    expect(await lackingText.text(), 'the gate names the missing permission: the token still has its grants, so it is not "no access"').toMatch(/requires [a-z.*]+ permission in cluster/)

    // a cluster the person holds no grant on is theirs no more than before
    const other = await request.get('/api/v1/namespaces?cluster=self', { headers: { Authorization: `Bearer ${token}` }, failOnStatusCode: false })
    expect(other.status()).toBe(403)

    // the grant is taken away: k8s-service stops answering the old token within the lookup's 30 s (and the version moved)
    expect((await request.delete(`/api/v1/auth/admin/users/${big}/cluster-roles/${CLUSTER}`, { headers: bearer(admin) })).ok()).toBeTruthy()
    await expect
      .poll(async () => {
        const after = await gate(request, token)
        return after.status === 401 || after.refusedByTheGate
      }, { timeout: 45_000, intervals: [2_000] })
      .toBe(true)
  } finally {
    for (const id of users) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: bearer(admin), failOnStatusCode: false })
    await request.delete(`/api/v1/auth/admin/roles/${everythingId}`, { headers: bearer(admin), failOnStatusCode: false })
    await request.delete(`/api/v1/auth/admin/roles/${littleId}`, { headers: bearer(admin), failOnStatusCode: false })
  }
})

// The token an API key is exchanged for takes its grants from the lookup too when they do not fit: a Write ceiling over a
// person who holds every key of the catalog is far past the cookie's size. Its grants are the key's — the cluster it
// names and no other — and k8s-service reads them from the lookup (`gl` is read for its presence only).
test('the token of an API key whose grants do not fit holds none, and k8s-service reads the key\'s grants from the lookup', async ({ request }) => {
  test.setTimeout(120_000)
  const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
  const config = await request.get('/api/v1/auth/api-keys/config', { headers: bearer(admin) })
  test.skip(!(config.ok() && (await config.json()).enabled), 'API keys are disabled on this installation')
  const catalog = (await (await request.get('/api/v1/auth/permissions', { headers: bearer(admin) })).json()) as Array<{ permissions: Array<{ key: string }> }>
  const keys = catalog.flatMap((c) => c.permissions.map((p) => p.key)).filter((k) => !k.startsWith('admin.'))
  const roleName = `e2e-everything-key-${stamp()}`
  const made = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: roleName, permissions: keys } })
  expect(made.status(), `role: ${await made.text()}`).toBe(201)
  const roleId = (await made.json()).id as number
  const roles = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const member = (Array.isArray(roles) ? roles : roles.roles || roles.items || []).find((r: { name: string }) => r.name === 'Member')
  const email = `e2e-grants-key-${stamp()}@example.com`
  let userId = ''
  try {
    userId = await createUser(request, admin, email, member.id)
    const put = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: { role: roleName } })
    expect(put.status(), `grant: ${await put.text()}`).toBe(200)
    // the person holds `self` too, so a refusal of `self` for the key's token is the key's cluster list and not the person's lack of a grant
    const putSelf = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/self`, { headers: bearer(admin), data: { role: roleName } })
    expect(putSelf.status(), `grant self: ${await putSelf.text()}`).toBe(200)
    const user = await login(request, email, PW)
    const created = await request.post('/api/v1/auth/api-keys', { headers: bearer(user), data: { name: 'e2e catalog', expires_in_days: 1, cluster_ids: [CLUSTER], role_ceiling: 'Write' } })
    expect(created.status(), `key: ${await created.text()}`).toBe(201)
    const exchanged = await request.post('/api/v1/auth/token', { headers: { Authorization: `Bearer ${(await created.json()).key}` }, failOnStatusCode: false })
    expect(exchanged.status(), 'exchange').toBe(200)
    const token = (await exchanged.json()).access_token as string
    expect(token.length, 'the key\'s token stays under the size').toBeLessThan(3800)
    expect(holdsNoGrants(token), 'the key\'s token holds none of its grants (gl)').toBe(true)

    // another service reads the key's grants from the lookup: the cluster the key names passes the read gate, one it does not name is refused by it
    const named = await gate(request, token)
    expect(named.refusedByTheGate, `k8s-service refused the key on ${CLUSTER}, a cluster it names: ${named.status}`).toBe(false)
    // a lookup that gave k8s-service no grants would refuse this cluster as well ("no access to cluster"), so a 200 or the cluster's own 403 proves it read them
    expect([200, 403], 'past the gate, the cluster answers').toContain(named.status)
    const outside = await request.get('/api/v1/namespaces?cluster=self', { headers: { Authorization: `Bearer ${token}` }, failOnStatusCode: false })
    expect(outside.status(), 'a cluster outside the key').toBe(403)
    expect(await outside.text(), 'refused as outside the key\'s clusters, though the person holds `self`').toMatch(/no access to cluster/)
    // what auth-service itself says the token holds is the key's cluster alone
    const me = await (await request.get('/api/v1/auth/me', { headers: bearer(token) })).json()
    expect(Object.keys(me.permissions_matrix)).toEqual([CLUSTER])
  } finally {
    if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
    await request.delete(`/api/v1/auth/admin/roles/${roleId}`, { headers: bearer(admin), failOnStatusCode: false })
  }
})
