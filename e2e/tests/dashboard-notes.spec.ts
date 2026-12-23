import { test, expect, type APIRequestContext } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, openAs, stamp, type Person,
} from './dashboards-crud-support'

// The dashboards module's hand notes (docs/dashboards.md, "Notes on the time axis"): a person who may change the dashboard
// adds a note on the time axis and removes it after the confirm window, a person who may only read sees the notes and no
// form or remove button, a dashboard with no notes shows a reader nothing, and a service that serves no notes (404) or
// refuses the read (403) leaves the bar out of the page. An add and a remove each leave an audit row.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and the service serves notes (a 404 on the notes
// route skips with the reason). The dashboards and the Read account it makes are deleted at the end; the notes go with
// their dashboard.

const NOTES = (id: string) => `/api/v1/dashboards/${id}/annotations`
const AUDIT = (action: string) => `/api/v1/auth/admin/audit-logs?${new URLSearchParams({ action, limit: '50' })}`

async function auditCount(request: APIRequestContext, admin: string, action: string): Promise<number> {
  const res = await request.get(AUDIT(action), { headers: bearer(admin) })
  return res.ok() ? (((await res.json()).items ?? []) as unknown[]).length : -1
}

async function addNote(request: APIRequestContext, admin: string, id: string, text: string): Promise<string> {
  const res = await request.post(NOTES(id), { headers: bearer(admin), data: { text, time: new Date().toISOString() } })
  expect(res.status(), await res.text()).toBeLessThan(300)
  return (await res.json()).id as string
}

async function noteTexts(request: APIRequestContext, admin: string, id: string): Promise<string[]> {
  const from = new Date(Date.now() - 3 * 3600_000).toISOString()
  const to = new Date(Date.now() + 3600_000).toISOString()
  const res = await request.get(`${NOTES(id)}?${new URLSearchParams({ from, to })}`, { headers: bearer(admin) })
  expect(res.ok(), `read notes: ${res.status()}`).toBeTruthy()
  return ((await res.json()).annotations as { text: string }[]).map((n) => n.text)
}

test.describe('dashboard notes on the time axis', () => {
  let admin = ''
  let skip = ''
  let reader: Person | undefined
  let withNotes = ''
  let empty = ''
  const made = new Made()
  const run = `e2edash${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const a = await made.dashboard(request, admin, docOf(`e2e-notes-${run}-a`, `E2E notes ${run} a`), 'shared')
    const b = await made.dashboard(request, admin, docOf(`e2e-notes-${run}-b`, `E2E notes ${run} b`), 'shared')
    withNotes = a.dashboard.metadata.id
    empty = b.dashboard.metadata.id
    const probe = await request.get(`${NOTES(withNotes)}?${new URLSearchParams({ from: new Date(Date.now() - 3600_000).toISOString(), to: new Date().toISOString() })}`, { headers: bearer(admin) })
    if (probe.status() === 404) {
      skip = 'the dashboards-service of this build serves no notes (404 on /annotations)'
      return
    }
    reader = await makePerson(request, admin, 'notes-read', 'Read')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    await dropPerson(request, admin, reader)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('a note typed in the form is added: it shows in the list and the count, the service holds it, and an audit row is left', async ({ page, request }) => {
    const text = `note ${run} typed`
    const before = await auditCount(request, admin, 'dashboard.annotation.create')
    await page.goto(`/dashboards/${withNotes}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-notes')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-note-form')).toHaveCount(0)
    await page.getByTestId('dashboard-notes-toggle').click()
    await expect(page.getByTestId('dashboard-note-form')).toBeVisible()
    // an empty note cannot be added: the button waits for words
    await expect(page.getByTestId('dashboard-note-add')).toBeDisabled()
    await page.getByTestId('dashboard-note-text').fill(text)
    await expect(page.getByTestId('dashboard-note-add')).toBeEnabled()
    await page.getByTestId('dashboard-note-add').click()
    await expect(page.getByTestId('dashboard-note').filter({ hasText: text })).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('dashboard-note-text')).toHaveValue('')
    await expect(page.getByTestId('dashboard-notes-count')).not.toHaveText(/^(No notes|이 시간 범위에)/)
    expect(await noteTexts(request, admin, withNotes)).toContain(text)
    if (before >= 0) await expect.poll(() => auditCount(request, admin, 'dashboard.annotation.create'), { timeout: 20_000 }).toBeGreaterThan(before)
  })

  test('a note removed after the confirm window is gone from the list and from the service, and the audit row is left', async ({ page, request }) => {
    const text = `note ${run} removed`
    await addNote(request, admin, withNotes, text)
    const before = await auditCount(request, admin, 'dashboard.annotation.delete')
    await page.goto(`/dashboards/${withNotes}?cluster=${CLUSTER}`)
    await page.getByTestId('dashboard-notes-toggle').click({ timeout: 20_000 })
    const row = page.getByTestId('dashboard-note').filter({ hasText: text })
    await expect(row).toHaveCount(1, { timeout: 20_000 })
    await row.getByTestId('dashboard-note-remove').click()
    // the window asks first: nothing is removed until it is confirmed
    await expect(page.getByTestId('confirm-dialog-ok')).toBeVisible()
    expect(await noteTexts(request, admin, withNotes)).toContain(text)
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(row).toHaveCount(0, { timeout: 20_000 })
    expect(await noteTexts(request, admin, withNotes)).not.toContain(text)
    if (before >= 0) await expect.poll(() => auditCount(request, admin, 'dashboard.annotation.delete'), { timeout: 20_000 }).toBeGreaterThan(before)
  })

  test('a person who may only read sees the notes and has no form and no remove button', async ({ browser, request }) => {
    const text = `note ${run} for readers`
    await addNote(request, admin, withNotes, text)
    const { context, page } = await openAs(browser, reader as Person)
    try {
      await page.goto(`/dashboards/${withNotes}?cluster=${CLUSTER}`)
      await expect(page.getByTestId('dashboard-notes')).toBeVisible({ timeout: 20_000 })
      await page.getByTestId('dashboard-notes-toggle').click()
      await expect(page.getByTestId('dashboard-note').filter({ hasText: text })).toHaveCount(1, { timeout: 20_000 })
      await expect(page.getByTestId('dashboard-note-form')).toHaveCount(0)
      await expect(page.getByTestId('dashboard-note-remove')).toHaveCount(0)
    } finally {
      await context.close()
    }
  })

  test('a dashboard with no notes shows a reader no notes bar, and the one who may change it gets the bar with the form', async ({ browser, page }) => {
    const { context, page: readerPage } = await openAs(browser, reader as Person)
    try {
      await readerPage.goto(`/dashboards/${empty}?cluster=${CLUSTER}`)
      await expect(readerPage.getByTestId('dashboard-view')).toBeVisible({ timeout: 20_000 })
      // the page has read the notes by now: the bar is left out, not drawn empty
      await readerPage.waitForLoadState('networkidle')
      await expect(readerPage.getByTestId('dashboard-notes')).toHaveCount(0)
    } finally {
      await context.close()
    }
    await page.goto(`/dashboards/${empty}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-notes')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-notes-count')).toHaveText(/^(No notes|이 시간 범위에)/)
  })

  for (const status of [404, 403]) {
    test(`a notes route that answers ${status} leaves the bar out of the page, with no error line`, async ({ page }) => {
      let asked = 0
      await page.route(new RegExp(`/api/v1/dashboards/${withNotes}/annotations(\\?|$)`), (route) => {
        asked += 1
        return route.fulfill({ status, json: { detail: status === 404 ? 'not found' : 'forbidden' } })
      })
      await page.goto(`/dashboards/${withNotes}?cluster=${CLUSTER}`)
      await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(0)
      await expect(page.getByTestId('dashboard-notes')).toHaveCount(0)
      await expect(page.getByTestId('dashboard-notes-failed')).toHaveCount(0)
    })
  }

  test('a notes route that fails (500) keeps the bar and says the notes could not be read', async ({ page }) => {
    await page.route(new RegExp(`/api/v1/dashboards/${withNotes}/annotations(\\?|$)`), (route) => route.fulfill({ status: 500, json: { detail: 'store down' } }))
    await page.goto(`/dashboards/${withNotes}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-notes-failed')).toContainText(/could not be read|읽지 못했습니다/, { timeout: 20_000 })
  })
})
