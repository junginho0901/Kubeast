import { test, expect, type APIRequestContext } from '@playwright/test'
import {
  ACT, ADMIN_EMAIL, ADMIN_PASSWORD, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, putDoc, readDoc, stamp, type Person,
} from './dashboards-crud-support'

// The dashboards module's history: the versions of a dashboard newest first, one version's document, and a restore that
// saves an older version as a new one. The history screen is driven for the list, the version panel and the restore
// window; the owner-only fields a non-owner's restore keeps, and the refusals, are read through the API.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise. Each test makes its own
// dashboard, so a test that fails does not move the next one's versions.

test.describe('dashboards: history and restore', () => {
  let admin = ''
  let skip = ''
  let writer: Person | undefined
  let reader: Person | undefined
  const made = new Made()
  const run = `e2edash${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    writer = await makePerson(request, admin, 'hist-writer', 'Write')
    reader = await makePerson(request, admin, 'hist-reader', 'Read')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    await dropPerson(request, admin, writer)
    await dropPerson(request, admin, reader)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  // A dashboard saved three times by its owner: titles "<base> one" (version 1), "<base> two" and "<base> three".
  async function threeVersions(request: APIRequestContext, visibility = 'private') {
    const base = `E2E hist${run}${stamp()}x`
    const name = base.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const env = await made.dashboard(request, admin, docOf(name, `${base} one`), visibility, 'first')
    const id = env.dashboard.metadata.id
    let at = env.dashboard
    for (const [n, word] of [[2, 'two'], [3, 'three']] as const) {
      const next = structuredClone(at)
      next.metadata.title = `${base} ${word}`
      const res = await putDoc(request, admin, id, next, { message: `save ${word}` })
      expect(res.status(), await res.text()).toBe(200)
      at = (await res.json()).dashboard
      expect(at.metadata.version).toBe(n)
    }
    return { id, base, name }
  }

  test('the versions come newest first with author and note, and one version reads as it was saved', async ({ request }) => {
    const { id, base } = await threeVersions(request)
    const list = await (await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(admin) })).json()
    expect(list.items.map((v: any) => v.version)).toEqual([3, 2, 1])
    expect(list.items.map((v: any) => v.message)).toEqual(['save three', 'save two', 'first'])
    expect(new Set(list.items.map((v: any) => v.author_user_id)).size, 'one author').toBe(1)

    const one = await (await request.get(`/api/v1/dashboards/${id}/versions/1`, { headers: bearer(admin) })).json()
    expect(one.version).toBe(1)
    expect(one.dashboard.metadata.title).toBe(`${base} one`)
    expect(one.dashboard.metadata.id).toBe(id)

    expect((await request.get(`/api/v1/dashboards/${id}/versions/99`, { headers: bearer(admin) })).status(), 'no such version').toBe(404)
    expect((await request.get(`/api/v1/dashboards/${id}/versions/abc`, { headers: bearer(admin) })).status(), 'not a number').toBe(400)
    expect((await request.get(`/api/v1/dashboards/${id}/versions/0`, { headers: bearer(admin) })).status(), 'versions start at 1').toBe(400)
  })

  test('the history screen lists every version, marks the current one and shows how a version differs', async ({ request, page }) => {
    const { id, base } = await threeVersions(request)
    await page.goto(`/dashboards/${id}/history`, ACT)
    await expect(page.getByTestId('history-table')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('history-row')).toHaveCount(3)
    await expect(page.getByTestId('history-row').first()).toHaveAttribute('data-version', '3')
    await expect(page.getByTestId('history-row').first().getByTestId('history-current')).toHaveCount(1)
    await expect(page.getByTestId('history-current')).toHaveCount(1)

    const first = page.locator('[data-testid="history-row"][data-version="1"]')
    await first.getByTestId('history-view').click(ACT)
    const panel = page.getByTestId('history-version')
    await expect(panel).toHaveAttribute('data-version', '1', { timeout: 20_000 })
    await expect(panel.getByTestId('history-version-json')).toContainText(`${base} one`)
    await expect(panel.getByTestId('history-diff-same')).toHaveCount(0)
    await expect(panel.getByTestId('history-diff-row').first()).toContainText('title')

    await panel.getByTestId('history-version-close').click(ACT)
    await expect(page.getByTestId('history-version')).toHaveCount(0)
  })

  test('a restore from the history screen saves the old version as the next one, with the note typed', async ({ request, page }) => {
    const { id, base } = await threeVersions(request)
    await page.goto(`/dashboards/${id}/history`, ACT)
    await expect(page.getByTestId('history-row')).toHaveCount(3, { timeout: 20_000 })

    await page.locator('[data-testid="history-row"][data-version="1"]').getByTestId('history-restore').click(ACT)
    await expect(page.getByTestId('history-restore-dialog')).toBeVisible()
    await expect(page.getByTestId('history-restore-note')).toContainText('version 4')
    await page.getByTestId('history-restore-message').fill('back to one', ACT)
    await page.getByTestId('history-restore-confirm').click(ACT)

    await expect(page.getByTestId('history-restored')).toContainText('version 4', { timeout: 20_000 })
    await expect(page.getByTestId('history-row')).toHaveCount(4)
    await expect(page.getByTestId('history-row').first()).toHaveAttribute('data-version', '4')

    const now = await readDoc(request, admin, id)
    expect(now.dashboard.metadata.version).toBe(4)
    expect(now.dashboard.metadata.title).toBe(`${base} one`)
    const list = await (await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(admin) })).json()
    expect(list.items[0]).toMatchObject({ version: 4, message: 'back to one' })
    expect(list.items.length, 'the versions in between stay').toBe(4)
  })

  test('a restore over the API has a default note, and a version that is not there or not a number is refused', async ({ request }) => {
    const { id, base } = await threeVersions(request)
    const res = await request.post(`/api/v1/dashboards/${id}/versions/2/restore`, { headers: bearer(admin) })
    expect(res.status(), await res.text()).toBe(200)
    const restored = await res.json()
    expect(restored.dashboard.metadata.version).toBe(4)
    expect(restored.dashboard.metadata.title).toBe(`${base} two`)
    const list = await (await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(admin) })).json()
    expect(list.items[0].message).toBe('Restored version 2')

    expect((await request.post(`/api/v1/dashboards/${id}/versions/99/restore`, { headers: bearer(admin) })).status(), 'no such version').toBe(404)
    expect((await request.post(`/api/v1/dashboards/${id}/versions/abc/restore`, { headers: bearer(admin) })).status(), 'not a number').toBe(400)
    const long = await request.post(`/api/v1/dashboards/${id}/versions/1/restore`, { headers: bearer(admin), data: { message: 'x'.repeat(256) } })
    expect(long.status(), 'a note past 255 characters').toBe(400)
    expect((await readDoc(request, admin, id)).dashboard.metadata.version, 'refused restores save nothing').toBe(4)
  })

  test('a writer who is not the owner restores the content and keeps the owner\'s name, folder and visibility; a reader restores nothing', async ({ request }) => {
    const { id, base, name } = await threeVersions(request, 'shared')
    const w = writer as Person
    const r = reader as Person

    const current = (await readDoc(request, admin, id)).dashboard
    const renamed = structuredClone(current)
    renamed.metadata.name = `${name}-now`
    renamed.metadata.folder = 'e2e-hist-now'
    const rename = await putDoc(request, admin, id, renamed, { message: 'owner renames' })
    expect(rename.status(), await rename.text()).toBe(200)

    const res = await request.post(`/api/v1/dashboards/${id}/versions/1/restore`, { headers: bearer(w.token), data: { message: 'writer restores one' } })
    expect(res.status(), await res.text()).toBe(200)
    const body = await res.json()
    expect(body.dashboard.metadata.title, 'the content comes back').toBe(`${base} one`)
    expect(body.dashboard.metadata.name, 'the name stays').toBe(`${name}-now`)
    expect(body.dashboard.metadata.folder, 'the folder stays').toBe('e2e-hist-now')
    expect(body.visibility, 'the visibility stays').toBe('shared')
    expect(body.dashboard.metadata.version).toBe(5)

    const denied = await request.post(`/api/v1/dashboards/${id}/versions/1/restore`, { headers: bearer(r.token) })
    expect(denied.status()).toBe(403)
    const readsHistory = await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(r.token) })
    expect(readsHistory.status()).toBe(200)
    expect((await readsHistory.json()).items.length).toBe(5)
  })

  test('another person\'s private dashboard has no history and no restore', async ({ request }) => {
    const { id } = await threeVersions(request, 'private')
    const w = writer as Person
    expect((await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(w.token) })).status()).toBe(404)
    expect((await request.get(`/api/v1/dashboards/${id}/versions/1`, { headers: bearer(w.token) })).status()).toBe(404)
    expect((await request.post(`/api/v1/dashboards/${id}/versions/1/restore`, { headers: bearer(w.token) })).status()).toBe(404)
    expect((await readDoc(request, admin, id)).dashboard.metadata.version).toBe(3)
  })
})
