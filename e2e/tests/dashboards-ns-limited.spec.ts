import { test, expect, type Page } from '@playwright/test'
import {
  ACT, ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, classicJson, docOf, dropPerson, login, makePerson, moduleOff, openAs, putDoc,
  readDoc, stamp, type Person,
} from './dashboards-crud-support'

// A grant limited to namespaces on the dashboards module (docs/dashboards.md, "Private and shared"): it reads a cluster's
// shared dashboards, their versions and the list as a grant of the whole cluster does, without the Grafana JSON an
// imported dashboard came from; it creates, saves, imports, restores, deletes and exports nothing (403). Two people
// hold such a grant, one with the Read role and one with Write, and each is held to the same answers over the API;
// the Write one is also signed in on the screens, which offer none of the controls the service would refuse.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise. Every dashboard and
// account it makes is deleted at the end.

test.describe('dashboards: a grant limited to namespaces', () => {
  let admin = ''
  let skip = ''
  let nsRead: Person | undefined
  let nsWrite: Person | undefined
  let id = ''
  let title = ''
  let tok = ''
  const made = new Made()
  const run = `e2edash${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    nsRead = await makePerson(request, admin, 'ns-read', 'Read', ['default'])
    nsWrite = await makePerson(request, admin, 'ns-write', 'Write', ['default'])
    // one shared dashboard that came from Grafana (it holds source.raw), saved twice so its history has a past version
    tok = `nslim${run}${stamp()}x`
    title = `E2E ${tok}`
    const env = await made.imported(request, admin, { grafana: classicJson(title, `e2e-${tok}`), cluster: CLUSTER, visibility: 'shared' })
    id = env.dashboard.metadata.id
    const next = structuredClone(env.dashboard)
    next.metadata.description = 'saved once more'
    const saved = await putDoc(request, admin, id, next, { message: 'second' })
    expect(saved.status(), await saved.text()).toBe(200)
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    await dropPerson(request, admin, nsRead)
    await dropPerson(request, admin, nsWrite)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the owner has the Grafana JSON of the import, as the control for what the limited grants do not get', async ({ request }) => {
    const env = await readDoc(request, admin, id)
    expect(env.dashboard.source?.kind).toBe('grafana-v1')
    expect(env.dashboard.source?.raw).toBeTruthy()
    expect(env.dashboard.metadata.version).toBe(2)
  })

  for (const who of ['nsRead', 'nsWrite'] as const) {
    const person = () => (who === 'nsRead' ? nsRead : nsWrite) as Person

    test(`${who}: reads the list, the dashboard and its versions, the dashboard's Grafana JSON left out`, async ({ request }) => {
      const h = { headers: bearer(person().token) }
      const list = await (await request.get(`/api/v1/dashboards/?q=${tok}`, h)).json()
      expect(list.items.find((r: any) => r.id === id), 'the list holds it').toMatchObject({ title, visibility: 'shared', version: 2 })

      const one = await readDoc(request, person().token, id)
      expect(one.dashboard.metadata.title).toBe(title)
      expect(one.dashboard.source?.kind, 'the source stays').toBe('grafana-v1')
      expect(one.dashboard.source?.uid).toBe(`e2e-${tok}`)
      expect(one.dashboard.source?.raw, 'its Grafana JSON does not').toBeUndefined()

      const versions = await (await request.get(`/api/v1/dashboards/${id}/versions`, h)).json()
      expect(versions.items.map((v: any) => v.version)).toEqual([2, 1])
      const past = await (await request.get(`/api/v1/dashboards/${id}/versions/1`, h)).json()
      expect(past.dashboard.metadata.title).toBe(title)
      expect(past.dashboard.source?.raw, 'a version leaves it out too').toBeUndefined()
    })

    test(`${who}: creates, saves, imports, restores, deletes and exports nothing, and the dashboard stays as it was`, async ({ request }) => {
      const h = { headers: bearer(person().token) }
      const current = (await readDoc(request, admin, id)).dashboard
      const doc = docOf(`e2e-${tok}-${who.toLowerCase()}`, `${title} ${who}`)

      const create = await request.post('/api/v1/dashboards/', { headers: h.headers, data: { dashboard: doc, message: 'no' } })
      if (create.status() === 201) made.track((await create.json()).dashboard.metadata.id, person().token)
      expect(create.status(), 'create').toBe(403)
      const save = await putDoc(request, person().token, id, current)
      expect(save.status(), 'save').toBe(403)
      const imported = await request.post('/api/v1/dashboards/import', { headers: h.headers, data: { grafana: classicJson(`${title} ${who}`, `e2e-${tok}-${who}`), cluster: CLUSTER } })
      if (imported.status() === 201) made.track((await imported.json()).dashboard.metadata.id, person().token)
      expect(imported.status(), 'import').toBe(403)
      const restore = await request.post(`/api/v1/dashboards/${id}/versions/1/restore`, h)
      expect(restore.status(), 'restore').toBe(403)
      const del = await request.delete(`/api/v1/dashboards/${id}`, h)
      expect(del.status(), 'delete').toBe(403)
      const exported = await request.get(`/api/v1/dashboards/${id}/export`, h)
      expect(exported.status(), 'export').toBe(403)

      if (who === 'nsWrite') {
        // a Write grant is refused for its limit, in words that say so
        for (const res of [create, save, restore, del]) expect((await res.json()).detail).toContain('limited to namespaces')
        expect((await exported.json()).detail).toContain('limited to namespaces')
      }

      const after = await readDoc(request, admin, id)
      expect(after.dashboard.metadata.version, 'nothing was saved or restored').toBe(2)
      const made2 = await (await request.get(`/api/v1/dashboards/?q=${tok}`, { headers: bearer(admin) })).json()
      expect(made2.items, 'nothing was created or imported').toHaveLength(1)
    })
  }

  async function sawMe(page: Page, go: () => Promise<unknown>) {
    const me = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/auth/me'), ACT)
    await go()
    await me
    // the controls are drawn once /auth/me has been read: give that render a moment before counting what is absent
    await page.waitForTimeout(1000)
  }

  test('the screens of a Write grant limited to namespaces offer no new, import, edit, export, restore or delete', async ({ browser, page }) => {
    const w = nsWrite as Person

    // the control: the admin's own screens do offer them, so the selectors below are the right ones
    await page.goto('/dashboards', ACT)
    await expect(page.getByTestId('dashboards-new')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('dashboards-import')).toHaveCount(1)
    await page.goto(`/dashboards/${id}`, ACT)
    await expect(page.getByTestId('dashboard-edit')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('dashboard-export')).toHaveCount(1)
    await page.goto(`/dashboards/${id}/history`, ACT)
    await expect(page.getByTestId('history-restore')).toHaveCount(1, { timeout: 20_000 })

    const { context, page: limited } = await openAs(browser, w)
    try {
      await sawMe(limited, () => limited.goto('/dashboards', ACT))
      await limited.getByTestId('dashboards-search').fill(tok, ACT)
      await expect(limited.getByTestId('dashboards-row').filter({ hasText: title })).toHaveCount(1, { timeout: 20_000 })
      await expect(limited.getByTestId('dashboards-new')).toHaveCount(0)
      await expect(limited.getByTestId('dashboards-import')).toHaveCount(0)

      await sawMe(limited, () => limited.goto(`/dashboards/${id}`, ACT))
      await expect(limited.getByTestId('dashboard-view')).toHaveAttribute('data-dashboard', id, { timeout: 20_000 })
      await expect(limited.getByTestId('dashboard-history-link')).toHaveCount(1)
      await expect(limited.getByTestId('dashboard-edit')).toHaveCount(0)
      await expect(limited.getByTestId('dashboard-export')).toHaveCount(0)

      await sawMe(limited, () => limited.goto(`/dashboards/${id}/history`, ACT))
      await expect(limited.getByTestId('history-row')).toHaveCount(2, { timeout: 20_000 })
      await expect(limited.getByTestId('history-current')).toHaveCount(1)
      await expect(limited.getByTestId('history-restore')).toHaveCount(0)

      await limited.goto(`/dashboards/${id}/edit`, ACT)
      await expect(limited.getByTestId('editor-limited')).toContainText('limited to namespaces', { timeout: 20_000 })
      await limited.getByTestId('editor-tab-settings').click(ACT)
      await expect(limited.getByTestId('editor-delete')).toHaveCount(0)
    } finally {
      await context.close()
    }
  })
})
