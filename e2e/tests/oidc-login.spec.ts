import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SESSION_COOKIE, sessionToken } from './session-token'
import { skipUnlessKit } from './kit-flag'
import { runKind } from './kind-names'

// OpenID Connect sign-in against a mock provider (e2e/scripts/oidc-mock.sh up).
// The provider is reached as host.docker.internal:8080 by both auth-service
// (from inside kind) and the browser (mapped to 127.0.0.1 here), so the issuer
// matches. Skipped when the server reports no provider.
test.use({
  storageState: { cookies: [], origins: [] },
  launchOptions: { args: ['--host-resolver-rules=MAP host.docker.internal 127.0.0.1'] },
})

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''

test.beforeEach(async ({ request }) => {
  const cfg = await (await request.get('/api/v1/auth/oidc/config')).json()
  skipUnlessKit('E2E_OIDC_MOCK', !cfg.enabled ? 'OIDC not enabled on auth-service — run e2e/scripts/oidc-mock.sh up' : cfg.display_name !== 'Mock IdP' ? `OIDC points at ${cfg.display_name}, not the mock (oidc-keycloak.spec.ts covers Keycloak)` : '')
})

// Accounts the mock provisions, removed after the run.
const created: string[] = []
function newEmail(name: string): string {
  const email = `${name}-${Date.now()}@example.com`
  created.push(email)
  return email
}

// Drive the mock provider's login form: any username, plus the claims the ID
// token should carry. Starts signed out from a blank page, so an app page left
// open cannot answer the cleared cookie with its own redirect and abort this one.
async function signInWithMock(page: Page, claims: Record<string, unknown>) {
  await page.goto('about:blank')
  await page.context().clearCookies()
  await page.goto('/login')
  await page.getByTestId('sso-login').click()
  await page.waitForURL(/host\.docker\.internal:8080\/default\/authorize/)
  await page.locator('input[name="username"]').fill(String(claims.email))
  await page.locator('textarea[name="claims"]').fill(JSON.stringify(claims))
  await page.locator('input[type="submit"]').click()
}

async function me(page: Page) {
  const res = await page.request.get('/api/v1/auth/me')
  return { status: res.status(), body: res.ok() ? await res.json() : null }
}

async function adminToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), 'admin login should succeed — set E2E_USER_EMAIL / E2E_USER_PASSWORD').toBeTruthy()
  return sessionToken(res)
}

// The kind cluster kubeast's database, for a row no route writes any more. The kubeconfig comes from `kind get
// kubeconfig` into a directory of its own, never from the shell's KUBECONFIG, and close() removes it; null when there is
// no such cluster or its postgres does not answer.
type KindPsql = { run: (sql: string) => string; close: () => void }
function kindPsql(): KindPsql | null {
  let dir = ''
  const close = () => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-oidc-'))
    const kc = path.join(dir, 'kubeconfig')
    fs.writeFileSync(kc, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')], { encoding: 'utf8' }), { mode: 0o600 })
    const run = (sql: string) => execFileSync('kubectl', ['--kubeconfig', kc, '--context', `kind-${runKind('kubeast')}`, '-n', 'kubeast', 'exec', 'deploy/postgres', '--',
      'psql', '-U', 'kubeast', '-d', 'kubeast', '-tAc', sql], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
    run('SELECT 1')
    return { run, close }
  } catch {
    close()
    return null
  }
}

// run on db, skipping the test with the reason when psql fails there.
function psqlOrSkip(db: KindPsql, sql: string): string {
  try {
    return db.run(sql)
  } catch (err) {
    test.skip(true, `psql in the kind cluster kubeast failed: ${String(err).split('\n')[0]}`)
    return ''
  }
}

// The user.login.failed rows of one account, newest first.
async function signInFailures(request: APIRequestContext, headers: Record<string, string>, email: string) {
  const audit = await (await request.get('/api/v1/auth/admin/audit-logs', { headers, params: { action: 'user.login.failed', limit: 200 } })).json()
  const rows = ((Array.isArray(audit) ? audit : audit.items) || []) as Array<{ TargetEmail?: string; Error?: string; After?: { reason?: string; auth_source?: string } }>
  return rows.filter((r) => r.TargetEmail === email)
}

test.describe('OIDC sign-in', () => {
  test.afterAll(async ({ request }) => {
    if (!created.length) return
    const headers = { Authorization: `Bearer ${await adminToken(request)}` }
    const users = await (await request.get('/api/v1/auth/admin/users?limit=500', { headers })).json()
    for (const u of users.filter((x: { email: string }) => created.includes(x.email))) {
      await request.delete(`/api/v1/auth/admin/users/${u.id}`, { headers, failOnStatusCode: false })
    }
  })

  test('login page shows the provider button and the config is public', async ({ page, request }) => {
    const cfg = await (await request.get('/api/v1/auth/oidc/config')).json()
    expect(cfg).toMatchObject({ enabled: true, display_name: 'Mock IdP' })
    await page.goto('/login')
    await expect(page.getByTestId('sso-login')).toContainText('Mock IdP')
  })

  test('first sign-in provisions the user with the mapped account level and sets the session cookie', async ({ page }) => {
    const email = newEmail('alice')
    await signInWithMock(page, {
      email,
      email_verified: true,
      name: 'Alice',
      groups: ['kubeast-users', 'unrelated-team'],
    })
    // Back in the app, signed in: the login form is gone and /auth/me answers.
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20000 })
    const { status, body } = await me(page)
    expect(status).toBe(200)
    expect(body.email).toBe(email)
    expect(body.name).toBe('Alice')
    expect(body.role?.name).toBe('Member')
    expect(body.auth_source).toBe('oidc')

    const cookies = await page.context().cookies()
    const session = cookies.find((c) => c.name === SESSION_COOKIE)
    expect(session?.httpOnly).toBe(true)
    // The one-shot login state cookie is consumed by the callback.
    expect(cookies.find((c) => c.name === 'kubeast.oidc')).toBeUndefined()
  })

  test('groups drive the account level on every sign-in (sync up, then down)', async ({ page }) => {
    const email = newEmail('bob')
    await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-users'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    expect((await me(page)).body.role?.name).toBe('Member')

    await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-admins'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    expect((await me(page)).body.role?.name).toBe('Admin')

    // Removed from every mapped group: back to the default role (Pending).
    await signInWithMock(page, { email, email_verified: true, groups: ['unrelated-team'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    expect((await me(page)).body.role?.name).toBe('Pending')
  })

  test('cluster groups grant and revoke a per-cluster role', async ({ page }) => {
    const email = newEmail('erin')
    const signIn = async (groups: string[]) => {
      await signInWithMock(page, { email, email_verified: true, groups })
      await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
      return (await me(page)).body
    }
    let body = await signIn(['kubeast-users', 'kubeast:cluster:default:Read'])
    expect(body.role?.name).toBe('Member')
    expect(body.cluster_roles?.default).toBe('Read')

    // With a cluster to show, the app renders pages; a provisioned account has
    // no password to change. (A Member without any grant only sees the
    // "no accessible cluster" screen.)
    await page.goto('/account')
    await expect(page.getByText(/Signed-in account information|로그인된 계정 정보/)).toBeVisible()
    await expect(page.getByRole('button', { name: /Change password|비밀번호 변경/ })).toHaveCount(0)

    body = await signIn(['kubeast-users', 'kubeast:cluster:default:Write', 'kubeast:cluster:default:Read'])
    expect(body.cluster_roles?.default).toBe('Write')

    // The cluster group is gone at the provider: the grant goes with it.
    body = await signIn(['kubeast-users'])
    expect(body.role?.name).toBe('Member')
    expect(body.cluster_roles?.default).toBeUndefined()
  })

  test('an email outside the allowed domains is refused', async ({ page }) => {
    await signInWithMock(page, { email: `eve-${Date.now()}@evil.example`, email_verified: true, groups: [] })
    await page.waitForURL(/\/login\?error=oidc_domain/)
    await expect(page.getByTestId('sso-error')).toBeVisible()
    expect((await me(page)).status).toBe(401)
  })

  test('a first sign-in named as a cluster\'s own user is refused, with the reason on screen', async ({ page, request }) => {
    const email = `system:e2e-${Date.now()}@example.com`
    await signInWithMock(page, { email, email_verified: true, groups: [] })
    await page.waitForURL(/\/login\?error=oidc_email_invalid/)
    await expect(page.getByTestId('sso-error')).toContainText(/colon|콜론/)
    expect((await me(page)).status).toBe(401)
    const token = await adminToken(request)
    const users = await (await request.get('/api/v1/auth/admin/users?limit=200', { headers: { Authorization: `Bearer ${token}` } })).json()
    expect((users as Array<{ email: string }>).map((u) => u.email), 'no account was made').not.toContain(email)
  })

  test('an unverified email is refused', async ({ page }) => {
    await signInWithMock(page, { email: newEmail('mallory'), email_verified: false })
    await page.waitForURL(/\/login\?error=oidc_email_unverified/)
    expect((await me(page)).status).toBe(401)
  })

  test('a callback without the login state cookie is refused', async ({ page }) => {
    await page.goto('/api/v1/auth/oidc/callback?code=x&state=y')
    await page.waitForURL(/\/login\?error=oidc_state/)
    expect((await me(page)).status).toBe(401)
  })

  test('a provisioned account cannot sign in with a password', async ({ page, request }) => {
    const email = newEmail('carol')
    await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-users'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    const res = await request.post('/api/v1/auth/login', { data: { email, password: '' } })
    expect(res.status()).toBe(401)
    const res2 = await request.post('/api/v1/auth/login', { data: { email, password: 'anything-at-all-123' } })
    expect(res2.status()).toBe(401)
    // Refused for how the account signs in, not counted as a wrong password.
    const rows = await signInFailures(request, { Authorization: `Bearer ${await adminToken(request)}` }, email)
    expect(rows.map((r) => r.Error)).toEqual(['single_sign_on_account', 'single_sign_on_account'])
  })

  test('a password an account the provider made holds does not sign it in', async ({ page, request }) => {
    const db = kindPsql()
    test.skip(!db, 'no kind cluster kubeast whose postgres answers: the password is put on the account in the database')
    try {
      const psql = (sql: string) => psqlOrSkip(db!, sql)
      const email = newEmail('grace')
      const twin = newEmail('grace-twin')
      const password = 'E2e-sso-twin-sign-in-0791!'
      await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-users'] })
      await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
      // The account the sign-in made is in this database only when the run's address is that kind cluster's gateway.
      test.skip(psql(`SELECT count(*) FROM auth_users WHERE email = '${email}'`) !== '1',
        'the kind cluster kubeast is not the install this run signs in to: its database has no row of the account just made')
      const headers = { Authorization: `Bearer ${await adminToken(request)}` }
      const made = await request.post('/api/v1/auth/admin/users', { headers, data: { name: 'E2E SSO twin', email: twin, password } })
      expect(made.status(), await made.text()).toBe(201)

      // An admin's reset gave such accounts a password in an earlier version and is refused now: the twin's hash is copied in.
      psql(`UPDATE auth_users SET password_hash = (SELECT password_hash FROM auth_users WHERE email = '${twin}') WHERE email = '${email}' AND auth_source = 'oidc'`)
      expect(psql(`SELECT count(*) FROM auth_users WHERE email = '${email}' AND auth_source = 'oidc' AND password_hash = (SELECT password_hash FROM auth_users WHERE email = '${twin}')`)).toBe('1')
      const own = await request.post('/api/v1/auth/login', { data: { email: twin, password }, failOnStatusCode: false })
      expect(own.status(), 'the password signs in the account made with it').toBe(200)

      const res = await request.post('/api/v1/auth/login', { data: { email, password }, failOnStatusCode: false })
      expect(res.status()).toBe(401)
      expect((await res.json()).detail).toBe('Invalid credentials')
      const rows = await signInFailures(request, headers, email)
      expect(rows.map((r) => [r.Error, r.After?.auth_source])).toEqual([['single_sign_on_account', 'oidc']])
      expect(psql(`SELECT failed_logins FROM auth_users WHERE email = '${email}'`), 'no failure counted toward the lockout').toBe('0')
    } finally {
      db!.close()
    }
  })

  test('an admin password reset gives a provisioned account no password', async ({ page, request }) => {
    const email = newEmail('frank')
    await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-users'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    const headers = { Authorization: `Bearer ${await adminToken(request)}` }
    const users = (await (await request.get('/api/v1/auth/admin/users?limit=500', { headers })).json()) as Array<{ id: string; email: string; auth_source?: string }>
    const account = users.find((u) => u.email === email)
    expect(account?.auth_source).toBe('oidc')

    const res = await request.post(`/api/v1/auth/admin/users/${account!.id}/reset-password`, { headers })
    expect(res.status()).toBe(400)
    const body = await res.json()
    expect(body.detail).toMatch(/single sign-on/)
    expect(body.temporary_password).toBeUndefined()

    const audit = await (await request.get('/api/v1/auth/admin/audit-logs', { headers, params: { action: 'user.password.reset', limit: 200 } })).json()
    const rows = ((Array.isArray(audit) ? audit : audit.items) || []) as Array<Record<string, unknown>>
    expect(rows.filter((r) => r.TargetID === account!.id).map((r) => [r.Result, r.Error])).toEqual([['failure', 'single_sign_on_account']])
  })

  test('a self sign-up the provider reached signs in only through it', async ({ page, request }) => {
    const cfg = await (await request.get('/api/v1/auth/oidc/config')).json()
    test.skip(!cfg.registration, 'self sign-up is off (auth.allowRegistration): the account is made through the sign-up form')
    const email = newEmail('heidi')
    const password = 'E2e-self-sign-up-0791!'
    const headers = { Authorization: `Bearer ${await adminToken(request)}` }
    // The sign-up form, as a person who signs up: a password account waiting for approval, marked as a self sign-up.
    const made = await request.post('/api/v1/auth/register', { data: { name: 'E2E self sign-up', email, password }, failOnStatusCode: false })
    expect(made.status(), await made.text()).toBe(200)
    const id = (await made.json()).id as string
    const before = await request.post('/api/v1/auth/login', { data: { email, password }, failOnStatusCode: false })
    expect(before.status(), 'its password signs it in before the provider reaches it').toBe(200)

    // No groups claim, so the sign-in leaves the account level as it is.
    await signInWithMock(page, { email, email_verified: true })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    expect((await me(page)).body.auth_source).toBe('oidc')

    const res = await request.post('/api/v1/auth/login', { data: { email, password }, failOnStatusCode: false })
    expect(res.status()).toBe(401)
    expect((await res.json()).detail).toBe('Invalid credentials')
    const failures = await signInFailures(request, headers, email)
    expect(failures.map((r) => [r.Error, r.After?.auth_source])).toEqual([['single_sign_on_account', 'oidc']])

    const reset = await request.post(`/api/v1/auth/admin/users/${id}/reset-password`, { headers, failOnStatusCode: false })
    expect(reset.status()).toBe(400)
    expect((await reset.json()).temporary_password).toBeUndefined()

    const audit = await (await request.get('/api/v1/auth/admin/audit-logs', { headers, params: { action: 'user.account.link', limit: 200 } })).json()
    const links = ((Array.isArray(audit) ? audit : audit.items) || []) as Array<{ TargetEmail?: string; Before?: { auth_source?: string }; After?: { auth_source?: string; password_removed?: boolean } }>
    expect(links.filter((r) => r.TargetEmail === email).map((r) => [r.Before?.auth_source, r.After?.auth_source, r.After?.password_removed]))
      .toEqual([['password', 'oidc', true]])
  })

  test('an account an admin made waiting for approval keeps its password through the provider', async ({ page, request }) => {
    const email = newEmail('ivan')
    const password = 'E2e-admin-made-pending-0791!'
    const headers = { Authorization: `Bearer ${await adminToken(request)}` }
    const roles = await (await request.get('/api/v1/auth/roles', { headers })).json()
    const pending = (Array.isArray(roles) ? roles : roles.roles || roles.items || []).find((r: { name: string }) => r.name === 'Pending')
    expect(pending, 'a Pending role exists').toBeTruthy()
    const made = await request.post('/api/v1/auth/admin/users', { headers, data: { name: 'E2E made Pending', email, password, role_id: pending.id } })
    expect(made.status(), await made.text()).toBe(201)

    // No groups claim, so the sign-in leaves the account level as it is.
    await signInWithMock(page, { email, email_verified: true })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    expect((await me(page)).body.auth_source, 'an account an admin made stays a password account').toBe('password')

    const res = await request.post('/api/v1/auth/login', { data: { email, password }, failOnStatusCode: false })
    expect(res.status(), 'the password the admin gave still signs it in').toBe(200)
    const audit = await (await request.get('/api/v1/auth/admin/audit-logs', { headers, params: { action: 'user.account.link', limit: 200 } })).json()
    const links = ((Array.isArray(audit) ? audit : audit.items) || []) as Array<{ TargetEmail?: string }>
    expect(links.filter((r) => r.TargetEmail === email)).toEqual([])
  })

  test('audit rows: provision, role sync, and login success/failure name the OIDC path', async ({ page, request }) => {
    const email = newEmail('dave')
    await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-users'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))
    await signInWithMock(page, { email, email_verified: true, groups: ['kubeast-admins'] })
    await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.host.includes('host.docker.internal'))

    const token = await adminToken(request)
    // The list filters by action; rows for this user are picked out by email.
    const list = async (action: string) => {
      const res = await request.get('/api/v1/auth/admin/audit-logs', {
        headers: { Authorization: `Bearer ${token}` },
        params: { action, limit: 200 },
      })
      expect(res.ok()).toBeTruthy()
      const { items } = (await res.json()) as { items: Array<Record<string, unknown>> }
      return items.filter((e) => JSON.stringify(e).includes(email))
    }
    expect((await list('user.account.provision')).length).toBe(1)
    expect((await list('user.role.sync')).length).toBe(1)
    expect((await list('user.login.success')).length).toBeGreaterThanOrEqual(2)
  })
})
