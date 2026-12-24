import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { kitOn } from './kit-flag'

// What the dashboards-variables, -time, -edit, -explore, -builder and -chat-graph specs share: the admin's sign-in, the
// check that the dashboards module is on for the cluster, a dashboard made and removed through the API
// (/api/v1/dashboards/), and a tally of the Prometheus range reads a page makes (what the panels send to the query pool).

export const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
export const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
export const CLUSTER = process.env.E2E_DASHBOARDS_CLUSTER || process.env.E2E_CLICKPATH_CLUSTER || 'default'
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

export async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

/** The reason the specs skip, or '' when the dashboards module is on for the cluster. */
export async function moduleOff(request: APIRequestContext, admin: string): Promise<string> {
  const res = await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })
  const features = res.ok() ? await res.json() : {}
  const off = !res.ok() ? `the features of ${CLUSTER} were not read: ${res.status()}` : features.modules?.enabled?.includes('dashboards') ? '' : `the dashboards module must be on for ${CLUSTER}`
  // whether the run turned the module on is told from outside the product (E2E_DASHBOARDS=1): then an answer that has it off fails
  if (off && kitOn('E2E_DASHBOARDS')) throw new Error(`E2E_DASHBOARDS=1 but ${off}`)
  return off
}

export const stamp = () => Date.now().toString(36)

export const prom = (refId: string, expr: string, instant = false) => ({ refId, store: 'prometheus', expr, instant })

export interface Made {
  id: string
  version: number
}

/** A dashboard document of the cluster; spec holds the time, panels, layout and, when given, variables. */
export function dashboardOf(name: string, title: string, spec: Record<string, unknown>) {
  return {
    apiVersion: 'kubeast.io/dashboards/v1alpha1',
    kind: 'Dashboard',
    metadata: { name, title, scope: { cluster: CLUSTER } },
    spec,
  }
}

export async function createDashboard(request: APIRequestContext, admin: string, dashboard: unknown, message = 'e2e'): Promise<Made> {
  const created = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'private', message } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const body = (await created.json()).dashboard
  return { id: body.metadata.id as string, version: body.metadata.version as number }
}

export async function readDashboard(request: APIRequestContext, admin: string, id: string) {
  const res = await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(admin) })
  expect(res.ok(), `read ${id}: ${res.status()}`).toBeTruthy()
  return res.json() as Promise<{ dashboard: { metadata: { id: string; name: string; title: string; version: number; scope: { cluster: string } }; spec: any }; visibility: string; owner_user_id: string }>
}

export async function removeDashboard(request: APIRequestContext, admin: string, id: string): Promise<void> {
  await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin), failOnStatusCode: false })
}

/** The dashboards whose title holds text, as the list answers them (an empty list is a pass for "none was made"). */
export async function listByTitle(request: APIRequestContext, admin: string, text: string): Promise<{ id: string; name: string; title: string }[]> {
  const res = await request.get(`/api/v1/dashboards?${new URLSearchParams({ q: text })}`, { headers: bearer(admin) })
  expect(res.ok(), `list: ${res.status()}`).toBeTruthy()
  return (await res.json()).items
}

export interface RangeRead {
  query: string
  start: number
  end: number
  step: number
}

/**
 * Every Prometheus range read the page makes from now on (the panels' reads through /api/v1/obs/prometheus/query_range),
 * in order. Call it before the page goes to its address.
 */
export function watchRangeReads(page: Page): RangeRead[] {
  const reads: RangeRead[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (!u.pathname.endsWith('/prometheus/query_range')) return
    reads.push({ query: u.searchParams.get('query') ?? '', start: Number(u.searchParams.get('start')), end: Number(u.searchParams.get('end')), step: Number(u.searchParams.get('step')) })
  })
  return reads
}

/** The seconds a read covers, as the panel's window (step-aligned, so within one step of the range asked). */
export const spanOf = (r: RangeRead) => r.end - r.start
