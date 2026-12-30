import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'

// Per-cluster Access modal (cluster-management page): the inverse of the
// user-detail ClusterRoleMatrix — open a cluster's "Access" modal, grant a user
// a role, and confirm the grant is persisted (and revoke it).

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''

async function adminToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD } })
  expect(res.ok()).toBeTruthy()
  return sessionToken(res)
}

test('cluster Access modal grants + revokes a per-cluster role', async ({ page, request }) => {
  const auth = { Authorization: `Bearer ${await adminToken(request)}` }
  const email = `e2e-access-${Date.now()}@kubeast.local`
  let userId = ''
  try {
    const created = await request.post('/api/v1/auth/admin/users', {
      headers: auth,
      data: { name: 'E2E Access Modal', email, password: 'e2e-access-modal-throwaway' },
    })
    expect(created.status(), 'create throwaway user').toBe(201)
    userId = madeUser((await created.json()).id, auth)

    await page.goto('/admin/clusters')
    await page.waitForLoadState('domcontentloaded')

    // Open the Access modal for the default cluster.
    await page.getByTestId('access-cluster-default').click()
    await expect(page.getByTestId('cluster-access-list')).toBeVisible({ timeout: 10000 })

    // Add the throwaway user with the Read role (custom dropdowns: open → pick).
    await page.getByTestId('cluster-access-add-user').click()
    await page.getByTestId(`cluster-access-add-user-opt-${userId}`).click()
    await page.getByTestId('cluster-access-add-role').click()
    await page.getByTestId('cluster-access-add-role-opt-Read').click()
    await page.getByTestId('cluster-access-add-btn').click()

    // The grant is persisted on the user's per-cluster roles.
    await expect
      .poll(
        async () => {
          const r = await request.get(`/api/v1/auth/admin/users/${userId}/cluster-roles`, { headers: auth })
          return (await r.json()).default
        },
        { timeout: 10000 },
      )
      .toBe('Read')

    // And the cluster's reverse access list now includes the user.
    const listRes = await request.get('/api/v1/auth/admin/clusters/default/user-roles', { headers: auth })
    expect(listRes.ok()).toBeTruthy()
    const list = (await listRes.json()) as Array<{ user_id: string; role: string }>
    expect(list.some((g) => g.user_id === userId && g.role === 'Read')).toBeTruthy()

    // Revoke via the row's trash button (the window pages its grants: find the row by its email).
    await page.getByTestId('cluster-access-search').fill(email)
    await page.getByTestId(`cluster-access-revoke-${userId}`).click()
    await expect
      .poll(
        async () => {
          const r = await request.get(`/api/v1/auth/admin/users/${userId}/cluster-roles`, { headers: auth })
          return Object.keys(await r.json()).length
        },
        { timeout: 10000 },
      )
      .toBe(0)
  } finally {
    if (userId) {
      await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: auth, failOnStatusCode: false })
    }
  }
})

// A screen drawn before the person got a role elsewhere must not save over it.
const REFUSED = /already has a role on this cluster|이미 이 클러스터에 역할이/
const LIMIT = ['default']

async function throwawayUser(request: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await adminToken(request)}` }
  const email = `e2e-access-${Date.now()}@kubeast.local`
  const created = await request.post('/api/v1/auth/admin/users', {
    headers,
    data: { name: 'E2E Access Modal', email, password: 'e2e-access-modal-throwaway' },
  })
  expect(created.status(), 'create throwaway user').toBe(201)
  const id = madeUser((await created.json()).id as string, headers)
  return { id, email, headers }
}
type Throwaway = Awaited<ReturnType<typeof throwawayUser>>

async function giveLimitedRole(request: APIRequestContext, user: Throwaway) {
  const res = await request.put(`/api/v1/auth/admin/users/${user.id}/cluster-roles/default`, { headers: user.headers, data: { role: 'Read', namespaces: LIMIT } })
  expect(res.status(), await res.text()).toBe(200)
}

async function storedGrant(request: APIRequestContext, user: Throwaway) {
  const res = await request.get(`/api/v1/auth/admin/users/${user.id}/cluster-grants`, { headers: user.headers })
  expect(res.ok()).toBeTruthy()
  const grants = (await res.json()) as Array<{ cluster_id: string; role: string; namespaces?: string[] | null }>
  const g = grants.find((x) => x.cluster_id === 'default')
  return g && { role: g.role, namespaces: g.namespaces ?? [] }
}

// the user's detail on the Users page, once both reads of its cluster access have answered
async function openUserAccess(page: Page, user: Throwaway) {
  await page.goto('/admin/users')
  await page.getByTestId('admin-users-search').fill(user.email)
  const read = (what: string) => page.waitForResponse((r) => r.url().includes(`/auth/admin/users/${user.id}/${what}`))
  const reads = Promise.all([read('cluster-roles'), read('cluster-grants')])
  await page.getByTestId(`user-detail-${user.email}`).click()
  await reads
  await expect(page.getByTestId('cluster-role-default')).toContainText(/No access|접근 없음/)
}

test('Add in a window older than a limited grant is refused and the limit stays', async ({ page, request }) => {
  const user = await throwawayUser(request)
  await page.goto('/admin/clusters')
  const listed = page.waitForResponse((r) => r.url().includes('/auth/admin/clusters/default/user-roles'))
  await page.getByTestId('access-cluster-default').click()
  await listed
  await page.getByTestId('cluster-access-add-user').click()
  await page.getByTestId(`cluster-access-add-user-opt-${user.id}`).click()
  await page.getByTestId('cluster-access-add-role').click()
  await page.getByTestId('cluster-access-add-role-opt-Write').click()

  await giveLimitedRole(request, user)
  await page.getByTestId('cluster-access-add-btn').click()

  await expect(page.getByTestId('cluster-access-refusal')).toHaveText(REFUSED, { timeout: 15_000 })
  expect(await storedGrant(request, user)).toEqual({ role: 'Read', namespaces: LIMIT })
  // the list was read again: the grant is in it now
  await page.getByTestId('cluster-access-search').fill(user.email)
  await expect(page.getByTestId(`cluster-access-role-${user.id}`)).toContainText('Read')
})

test('a row showing No access over a limited grant is refused and the limit stays', async ({ page, request }) => {
  const user = await throwawayUser(request)
  await openUserAccess(page, user)

  await giveLimitedRole(request, user)
  await page.getByTestId('cluster-role-default').click()
  await page.getByTestId('cluster-role-default-opt-Write').click()

  await expect(page.getByTestId('cluster-role-matrix-refusal')).toHaveText(REFUSED, { timeout: 15_000 })
  expect(await storedGrant(request, user)).toEqual({ role: 'Read', namespaces: LIMIT })
  await expect(page.getByTestId('cluster-role-default')).toContainText('Read')
})

test('a first role chosen on a No access row is saved', async ({ page, request }) => {
  const user = await throwawayUser(request)
  await openUserAccess(page, user)

  await page.getByTestId('cluster-role-default').click()
  await page.getByTestId('cluster-role-default-opt-Write').click()

  await expect.poll(() => storedGrant(request, user), { timeout: 10_000 }).toEqual({ role: 'Write', namespaces: [] })
  await expect(page.getByTestId('cluster-role-matrix-refusal')).toHaveCount(0)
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
