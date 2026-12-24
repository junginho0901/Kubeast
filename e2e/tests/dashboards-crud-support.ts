import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { kitOn } from './kit-flag'

// What the dashboards-crud, -transfer, -history and -ns-limited specs share: the admin sign-in, a person made with one
// built-in role on the cluster (optionally limited to namespaces), a small dashboard document that draws no store, and
// the cleanup of what a spec made. Not a spec: the file name has no .spec.

export const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
export const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
export const CLUSTER = process.env.E2E_DASHBOARDS_CLUSTER || process.env.E2E_CLICKPATH_CLUSTER || 'default'
export const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:30080'
export const PW = 'E2e-dash-pass1!'
export const ACT = { timeout: 20_000 }
export const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const stamp = () => Date.now().toString(36)
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

export interface Person { id: string; email: string; token: string }
export interface Envelope {
  dashboard: { metadata: { id: string; name: string; title: string; description?: string; folder?: string; tags?: string[]; version: number; scope: { cluster: string } }; spec: any; source?: { kind: string; schemaVersion?: number; uid?: string; raw?: unknown } }
  visibility: string
  owner_user_id: string
}

export async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

// The reason the specs skip, or '' when the module is on for the cluster.
export async function moduleOff(request: APIRequestContext, admin: string): Promise<string> {
  const res = await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })
  const features = res.ok() ? await res.json() : {}
  const off = features.modules?.enabled?.includes('dashboards') ? '' : `the dashboards module must be on for ${CLUSTER}`
  // whether the run turned the module on is told from outside the product (E2E_DASHBOARDS=1): then an answer that has it off fails
  if (off && kitOn('E2E_DASHBOARDS')) throw new Error(`E2E_DASHBOARDS=1 but ${off}`)
  return off
}

async function roleId(request: APIRequestContext, admin: string, name: string): Promise<number> {
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const roles = Array.isArray(raw) ? raw : raw.roles || raw.items || []
  const role = roles.find((r: any) => String(r.name).toLowerCase() === name.toLowerCase())
  expect(role, `role ${name} exists`).toBeTruthy()
  return role.id
}

// A person with the global role Member and one built-in role on the cluster, limited to namespaces when they are given.
export async function makePerson(request: APIRequestContext, admin: string, label: string, role: 'Read' | 'Write', namespaces?: string[]): Promise<Person> {
  const email = `e2e-dash-${label}-${stamp()}@example.com`
  const created = await request.post('/api/v1/auth/admin/users', {
    headers: bearer(admin),
    data: { name: `E2E dashboards ${label}`, email, password: PW, role_id: await roleId(request, admin, 'Member') },
  })
  expect(created.status(), `create ${email}: ${await created.text()}`).toBe(201)
  const id = String((await created.json()).id)
  const grant = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, {
    headers: bearer(admin), data: namespaces ? { role, namespaces } : { role },
  })
  expect(grant.ok(), `grant ${role} to ${email}: ${await grant.text()}`).toBeTruthy()
  return { id, email, token: await login(request, email, PW) }
}

export async function dropPerson(request: APIRequestContext, admin: string, person?: Person) {
  if (person) await request.delete(`/api/v1/auth/admin/users/${person.id}`, { headers: bearer(admin), failOnStatusCode: false })
}

// A dashboard document of one text panel: it draws no store, so it needs no seed.
export function docOf(name: string, title: string, o: { folder?: string; tags?: string[] } = {}) {
  return {
    apiVersion: 'kubeast.io/dashboards/v1alpha1',
    kind: 'Dashboard',
    metadata: { name, title, ...(o.folder ? { folder: o.folder } : {}), ...(o.tags ? { tags: o.tags } : {}), scope: { cluster: CLUSTER } },
    spec: {
      time: { from: 'now-1h', to: 'now' },
      panels: { note: { kind: 'text', title: 'Note', options: { mode: 'markdown', content: 'made by the e2e spec' } } },
      layout: { items: [{ panel: 'note', x: 0, y: 0, w: 12, h: 3 }] },
    },
  }
}

// A classic Grafana dashboard JSON of one stat panel, at the schema version given (36 to 42 can be written as v2).
export function classicJson(title: string, uid: string, schemaVersion = 39) {
  return {
    uid, title, schemaVersion, tags: ['e2e-transfer'], time: { from: 'now-6h', to: 'now' },
    panels: [{ id: 1, type: 'stat', title: 'Up', gridPos: { x: 0, y: 0, w: 6, h: 4 }, targets: [{ refId: 'A', expr: 'up' }] }],
  }
}

export async function putDoc(request: APIRequestContext, token: string, id: string, dashboard: unknown, o: { visibility?: string; message?: string } = {}) {
  return request.put(`/api/v1/dashboards/${id}`, {
    headers: bearer(token), data: { dashboard, ...(o.visibility ? { visibility: o.visibility } : {}), message: o.message ?? 'e2e change' },
  })
}

export async function readDoc(request: APIRequestContext, token: string, id: string): Promise<Envelope> {
  const res = await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(token) })
  expect(res.status(), `read ${id}: ${await res.text()}`).toBe(200)
  return res.json()
}

// The dashboards a spec made, with the token of the owner that can delete each; afterAll deletes what is left.
export class Made {
  private rows: Array<{ id: string; token: string }> = []

  async dashboard(request: APIRequestContext, token: string, doc: unknown, visibility = 'private', message = 'e2e create'): Promise<Envelope> {
    const res = await request.post('/api/v1/dashboards/', { headers: bearer(token), data: { dashboard: doc, visibility, message } })
    expect(res.status(), `create: ${await res.text()}`).toBe(201)
    const env = (await res.json()) as Envelope
    this.rows.push({ id: env.dashboard.metadata.id, token })
    return env
  }

  async imported(request: APIRequestContext, token: string, body: Record<string, unknown>): Promise<Envelope> {
    const res = await request.post('/api/v1/dashboards/import', { headers: bearer(token), data: body })
    expect(res.status(), `import: ${await res.text()}`).toBe(201)
    const env = (await res.json()) as Envelope
    this.rows.push({ id: env.dashboard.metadata.id, token })
    return env
  }

  track(id: string, token: string) {
    this.rows.push({ id, token })
  }

  async clean(request: APIRequestContext) {
    for (const { id, token } of this.rows.splice(0)) await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(token), failOnStatusCode: false })
  }

  // what a spec made and did not track when a test failed (afterAll still runs); a killed run is caught only by the E2E *e2edash* leftover check
  async sweep(request: APIRequestContext, token: string, tag: string) {
    const res = await request.get(`/api/v1/dashboards/?${new URLSearchParams({ q: tag })}`, { headers: bearer(token), failOnStatusCode: false })
    if (!res.ok()) return
    for (const d of ((await res.json()).items ?? []) as Array<{ id: string }>) await request.delete(`/api/v1/dashboards/${d.id}`, { headers: bearer(token), failOnStatusCode: false })
  }
}

export async function loginUI(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login', ACT)
  await page.locator('input[autocomplete="email"]').first().fill(email, ACT)
  await page.locator('input[type="password"]').first().fill(password, ACT)
  await page.locator('button[type="submit"]').first().click(ACT)
  await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20000 })
}

// A browser context with no stored session, signed in as the person (the project's stored session is the admin's).
export async function openAs(browser: Browser, person: Person): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await loginUI(page, person.email, PW)
  return { context, page }
}
