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
const GATE = /requires [a-z.*]+ permission in cluster/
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
    expect(lacking.refusedByTheGate, 'the gate stops a person without the read permission').toBe(true)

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
