import { test, expect } from '@playwright/test'
import { bearer, createDashboard, dashboardOf, listByTitle, login, moduleOff, removeDashboard, stamp } from './dashboards-ui-support'

// The Dashboards list's personal marks: a star puts a dashboard first and is the person's own, the list narrows by
// owner, the dashboards a person opened are listed under Recent, and a star is taken off again.

const spec = { time: { from: 'now-1h', to: 'now' }, panels: { a: { kind: 'text', title: 'Note', options: { content: 'hello' } } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 4 }] } }

test.describe('dashboards stars and recent', () => {
  let admin = ''
  let skip = ''
  const tag = stamp()
  const ids: string[] = []

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    for (const n of ['a', 'b']) {
      const made = await createDashboard(request, admin, dashboardOf(`e2e-star-${n}-${tag}`, `E2E star ${n} ${tag}`, spec))
      ids.push(made.id)
    }
  })

  test.afterAll(async ({ request }) => {
    for (const id of ids) {
      await request.delete(`/api/v1/dashboards/${id}/star`, { headers: bearer(admin), failOnStatusCode: false })
      await removeDashboard(request, admin, id)
    }
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('a star puts the dashboard first in the list of its owner and goes when taken off', async ({ request }) => {
    const [, second] = ids
    expect((await request.put(`/api/v1/dashboards/${second}/star`, { headers: bearer(admin) })).status()).toBe(204)
    const starred = await (await request.get('/api/v1/dashboards/?starred=1', { headers: bearer(admin) })).json()
    expect(starred.items.map((d: { id: string }) => d.id)).toContain(second)
    const first = await (await request.get(`/api/v1/dashboards/?stars_first=1&q=${tag}`, { headers: bearer(admin) })).json()
    expect(first.items[0].id).toBe(second)
    expect(first.items[0].starred).toBe(true)
    expect((await request.delete(`/api/v1/dashboards/${second}/star`, { headers: bearer(admin) })).status()).toBe(204)
    const after = await (await request.get('/api/v1/dashboards/?starred=1', { headers: bearer(admin) })).json()
    expect(after.items.map((d: { id: string }) => d.id)).not.toContain(second)
  })

  test('the list narrows by owner', async ({ request }) => {
    const mine = await listByTitle(request, admin, tag)
    expect(mine.length).toBeGreaterThanOrEqual(2)
    const none = await (await request.get('/api/v1/dashboards/?author=nobody-wrote-it', { headers: bearer(admin) })).json()
    expect(none.items).toEqual([])
  })

  test('an opened dashboard is under Recent, and the star button on the screen sets and clears a star', async ({ page, request }) => {
    const [first] = ids
    // the service writes a Recent row only for a read that says it opened the dashboard (?opened=1, 74474a982)
    expect((await request.get(`/api/v1/dashboards/${first}?opened=1`, { headers: bearer(admin) })).ok()).toBeTruthy()
    const recent = await (await request.get('/api/v1/dashboards/recent', { headers: bearer(admin) })).json()
    expect(recent.items.map((d: { id: string }) => d.id)).toContain(first)
    await page.goto('/dashboards')
    await page.getByTestId('dashboards-search').fill(tag)
    const row = page.getByTestId('dashboards-row').filter({ hasText: `E2E star a ${tag}` })
    await row.getByTestId('dashboards-star').click()
    await expect(row.getByTestId('dashboards-star')).toHaveAttribute('aria-pressed', 'true')
    await row.getByTestId('dashboards-star').click()
    await expect(row.getByTestId('dashboards-star')).toHaveAttribute('aria-pressed', 'false')
  })
})
