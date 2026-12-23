import { test, expect } from '@playwright/test'
import {
  ACT, ADMIN_EMAIL, ADMIN_PASSWORD, ID_SHAPE, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, putDoc, readDoc, stamp,
  type Person,
} from './dashboards-crud-support'

// The dashboards module's own rows: make a dashboard, change its title, name, folder and visibility, delete it, and who
// may do which (the owner, another writer, a reader). The dashboards are one text panel each, made through the API
// (POST /api/v1/dashboards/), so no seed is needed; the list, settings and delete screens are driven for real.
//
// It runs when the dashboards module is on for the cluster (E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else
// default) and skips with the reason otherwise. Every dashboard and account it makes is deleted at the end.

test.describe('dashboards: create, change and delete', () => {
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
    writer = await makePerson(request, admin, 'writer', 'Write')
    reader = await makePerson(request, admin, 'reader', 'Read')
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

  // one name and title with a token a search finds
  const fresh = (kind: string) => {
    const tok = `${kind}${run}${stamp()}x`
    return { tok, name: `e2e-${tok}`, title: `E2E ${tok}` }
  }

  test('a new dashboard is private, at version 1, in the list API and on the list screen', async ({ request, page }) => {
    const { tok, name, title } = fresh('make')
    const env = await made.dashboard(request, admin, docOf(name, title, { folder: 'e2e-folder', tags: ['e2e-crud'] }), 'private', 'first save')
    const id = env.dashboard.metadata.id
    expect(id).toMatch(ID_SHAPE)
    expect(env.visibility).toBe('private')
    expect(env.dashboard.metadata.version).toBe(1)
    expect(env.dashboard.metadata.title).toBe(title)

    const one = await readDoc(request, admin, id)
    expect(one.dashboard.metadata.name).toBe(name)
    expect(one.owner_user_id).toBe(env.owner_user_id)

    const list = await (await request.get(`/api/v1/dashboards/?q=${tok}`, { headers: bearer(admin) })).json()
    const row = list.items.find((r: any) => r.id === id)
    expect(row, 'the list holds the new dashboard').toMatchObject({ name, title, folder: 'e2e-folder', visibility: 'private', version: 1, tags: ['e2e-crud'] })

    await page.goto('/dashboards', ACT)
    await page.getByTestId('dashboards-search').fill(tok, ACT)
    const screenRow = page.getByTestId('dashboards-row').filter({ hasText: title })
    await expect(screenRow).toHaveCount(1, { timeout: 20_000 })
    await expect(screenRow).toContainText('e2e-folder')
    await expect(screenRow).toContainText('Private')
  })

  test('a document the model refuses is a 400 naming the field, and a taken name in a folder is a 409', async ({ request }) => {
    const { name, title } = fresh('bad')
    const post = (dashboard: unknown, visibility?: string) =>
      request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, ...(visibility ? { visibility } : {}), message: 'e2e refused' } })
    const paths = async (res: Awaited<ReturnType<typeof post>>) => ((await res.json()).problems as Array<{ path: string }>).map((p) => p.path)

    const badName = await post(docOf('Bad Name', title))
    expect(badName.status()).toBe(400)
    expect(await paths(badName)).toContain('metadata.name')

    const noPanels = docOf(name, title)
    noPanels.spec.panels = {} as any
    noPanels.spec.layout = { items: [] }
    const none = await post(noPanels)
    expect(none.status()).toBe(400)
    expect(await paths(none)).toContain('spec.panels')

    const badVisibility = await post(docOf(name, title), 'public')
    expect(badVisibility.status()).toBe(400)
    expect(await paths(badVisibility)).toContain('visibility')

    const first = await made.dashboard(request, admin, docOf(name, title, { folder: 'e2e-a' }))
    const again = await post(docOf(name, title, { folder: 'e2e-a' }))
    expect(again.status()).toBe(409)
    const elsewhere = await post(docOf(name, title, { folder: 'e2e-b' }))
    expect(elsewhere.status(), 'the same name in another folder is a different dashboard').toBe(201)
    made.track((await elsewhere.json()).dashboard.metadata.id, admin)
    expect(first.dashboard.metadata.id).toMatch(ID_SHAPE)
  })

  test('a save at the version read is the next version; one at an older version is a 409', async ({ request }) => {
    const { name, title } = fresh('save')
    const env = await made.dashboard(request, admin, docOf(name, title))
    const id = env.dashboard.metadata.id

    const next = structuredClone(env.dashboard)
    next.metadata.title = `${title} two`
    const ok = await putDoc(request, admin, id, next, { message: 'second save' })
    expect(ok.status(), await ok.text()).toBe(200)
    expect((await ok.json()).dashboard.metadata.version).toBe(2)

    const stale = await putDoc(request, admin, id, next, { message: 'stale save' })
    expect(stale.status()).toBe(409)
    expect((await stale.json()).detail).toContain('read it again')

    const noVersion = structuredClone(env.dashboard)
    noVersion.metadata.version = 0
    const missing = await putDoc(request, admin, id, noVersion)
    expect(missing.status()).toBe(400)
    expect(((await missing.json()).problems as Array<{ path: string }>).map((p) => p.path)).toContain('metadata.version')

    const now = await readDoc(request, admin, id)
    expect(now.dashboard.metadata.version).toBe(2)
    expect(now.dashboard.metadata.title).toBe(`${title} two`)
  })

  test('the owner renames, moves to a folder and shares by saves; the list says so', async ({ request }) => {
    const { tok, name, title } = fresh('own')
    const env = await made.dashboard(request, admin, docOf(name, title))
    const id = env.dashboard.metadata.id

    const renamed = structuredClone(env.dashboard)
    renamed.metadata.name = `${name}-renamed`
    const r1 = await putDoc(request, admin, id, renamed, { message: 'rename' })
    expect(r1.status(), await r1.text()).toBe(200)
    const e1 = await r1.json()
    expect(e1.dashboard.metadata.name).toBe(`${name}-renamed`)
    expect(e1.dashboard.metadata.version).toBe(2)

    const moved = structuredClone(e1.dashboard)
    moved.metadata.folder = 'e2e-moved'
    const r2 = await putDoc(request, admin, id, moved, { message: 'move' })
    expect(r2.status(), await r2.text()).toBe(200)
    const e2 = await r2.json()
    expect(e2.dashboard.metadata.folder).toBe('e2e-moved')

    const shared = await putDoc(request, admin, id, e2.dashboard, { visibility: 'shared', message: 'share' })
    expect(shared.status(), await shared.text()).toBe(200)
    const e3 = await shared.json()
    expect(e3.visibility).toBe('shared')
    expect(e3.dashboard.metadata.version).toBe(4)

    const list = await (await request.get(`/api/v1/dashboards/?q=${tok}&folder=e2e-moved`, { headers: bearer(admin) })).json()
    expect(list.items.find((r: any) => r.id === id)).toMatchObject({ name: `${name}-renamed`, folder: 'e2e-moved', visibility: 'shared', version: 4 })
    const old = await (await request.get(`/api/v1/dashboards/?q=${tok}&folder=`, { headers: bearer(admin) })).json()
    expect(old.items.find((r: any) => r.id === id), 'the top-level folder no longer holds it').toBeUndefined()
  })

  test('the settings screen changes the title and the visibility and saves them as the next version', async ({ request, page }) => {
    const { name, title } = fresh('ui')
    const env = await made.dashboard(request, admin, docOf(name, title))
    const id = env.dashboard.metadata.id

    await page.goto(`/dashboards/${id}/edit`, ACT)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('editor-tab-settings').click(ACT)
    await page.getByTestId('settings-title').fill(`${title} edited`, ACT)
    await page.getByTestId('settings-visibility-shared').click(ACT)
    await page.getByTestId('editor-save').click(ACT)
    await page.getByTestId('editor-message').fill('from the settings tab', ACT)
    await page.getByTestId('editor-save-confirm').click(ACT)
    await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 20_000 })
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}`))

    const now = await readDoc(request, admin, id)
    expect(now.dashboard.metadata.title).toBe(`${title} edited`)
    expect(now.visibility).toBe('shared')
    expect(now.dashboard.metadata.version).toBe(2)
    expect(now.dashboard.metadata.name, 'the screen does not rename').toBe(name)
  })

  test('another writer finds a private dashboard nowhere; a shared one they change but cannot rename, move or hide', async ({ request }) => {
    const { name, title } = fresh('other')
    const env = await made.dashboard(request, admin, docOf(name, title, { folder: 'e2e-own' }), 'private')
    const id = env.dashboard.metadata.id
    const w = writer as Person
    const asWriter = { headers: bearer(w.token) }

    expect((await request.get(`/api/v1/dashboards/${id}`, asWriter)).status(), 'read').toBe(404)
    expect((await putDoc(request, w.token, id, env.dashboard)).status(), 'change').toBe(404)
    expect((await request.delete(`/api/v1/dashboards/${id}`, asWriter)).status(), 'delete').toBe(404)
    expect((await request.get(`/api/v1/dashboards/${id}/versions`, asWriter)).status(), 'versions').toBe(404)
    const hidden = await (await request.get('/api/v1/dashboards/', asWriter)).json()
    expect(hidden.items.find((r: any) => r.id === id), 'the list').toBeUndefined()

    const share = await putDoc(request, admin, id, env.dashboard, { visibility: 'shared', message: 'share it' })
    expect(share.status(), await share.text()).toBe(200)
    const sharedDoc = (await share.json()).dashboard

    const read = await readDoc(request, w.token, id)
    expect(read.visibility).toBe('shared')

    const edited = structuredClone(read.dashboard)
    edited.metadata.title = `${title} by the writer`
    const okChange = await putDoc(request, w.token, id, edited, { message: 'writer edit' })
    expect(okChange.status(), await okChange.text()).toBe(200)
    let at = (await okChange.json()).dashboard

    const renamed = structuredClone(at)
    renamed.metadata.name = `${name}-w`
    const noRename = await putDoc(request, w.token, id, renamed)
    expect(noRename.status()).toBe(403)
    expect((await noRename.json()).detail).toContain('Only its owner')

    const moved = structuredClone(at)
    moved.metadata.folder = 'e2e-writer'
    expect((await putDoc(request, w.token, id, moved)).status(), 'move').toBe(403)

    expect((await putDoc(request, w.token, id, at, { visibility: 'private' })).status(), 'hide').toBe(403)

    at = (await readDoc(request, admin, id)).dashboard
    expect(at.metadata.name).toBe(name)
    expect(at.metadata.folder).toBe('e2e-own')
    expect(at.metadata.title).toBe(`${title} by the writer`)
    expect(sharedDoc.metadata.version).toBe(2)
    expect(at.metadata.version).toBe(3)
  })

  test('a reader reads a shared dashboard and changes nothing: create, save and delete are 403', async ({ request }) => {
    const { name, title } = fresh('read')
    const env = await made.dashboard(request, admin, docOf(name, title), 'shared')
    const id = env.dashboard.metadata.id
    const r = reader as Person

    const read = await readDoc(request, r.token, id)
    expect(read.dashboard.metadata.title).toBe(title)

    const create = await request.post('/api/v1/dashboards/', { headers: bearer(r.token), data: { dashboard: docOf(`${name}-r`, title), message: 'no' } })
    if (create.status() === 201) made.track((await create.json()).dashboard.metadata.id, r.token)
    expect(create.status()).toBe(403)
    const save = await putDoc(request, r.token, id, env.dashboard)
    expect(save.status()).toBe(403)
    const del = await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(r.token) })
    expect(del.status()).toBe(403)

    const still = await readDoc(request, admin, id)
    expect(still.dashboard.metadata.version).toBe(1)
  })

  test('a delete is a 204, then the dashboard is gone from every read and write', async ({ request }) => {
    const { tok, name, title } = fresh('gone')
    const env = await made.dashboard(request, admin, docOf(name, title))
    const id = env.dashboard.metadata.id

    const del = await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin) })
    expect(del.status()).toBe(204)
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(admin) })).status(), 'read').toBe(404)
    expect((await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(admin) })).status(), 'versions').toBe(404)
    expect((await putDoc(request, admin, id, env.dashboard)).status(), 'save').toBe(404)
    expect((await request.post(`/api/v1/dashboards/${id}/versions/1/restore`, { headers: bearer(admin) })).status(), 'restore').toBe(404)
    expect((await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin) })).status(), 'delete again').toBe(404)
    const list = await (await request.get(`/api/v1/dashboards/?q=${tok}`, { headers: bearer(admin) })).json()
    expect(list.items.find((r: any) => r.id === id)).toBeUndefined()

    const badId = await request.delete('/api/v1/dashboards/not-an-id', { headers: bearer(admin) })
    expect(badId.status()).toBe(400)
  })

  test('the settings screen deletes a dashboard after its title is typed, and the list no longer shows it', async ({ request, page }) => {
    const { tok, name, title } = fresh('ui-del')
    const env = await made.dashboard(request, admin, docOf(name, title))
    const id = env.dashboard.metadata.id

    await page.goto(`/dashboards/${id}/edit`, ACT)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('editor-tab-settings').click(ACT)
    await page.getByTestId('editor-delete').click(ACT)
    await page.getByTestId('type-to-confirm').fill(title, ACT)
    await page.getByTestId('confirm-dialog-ok').click(ACT)
    await expect(page.getByTestId('dashboards-list-page')).toBeVisible({ timeout: 20_000 })
    await expect(page).toHaveURL(/\/dashboards$/)

    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(admin) })).status()).toBe(404)
    await page.getByTestId('dashboards-search').fill(tok, ACT)
    await expect(page.getByTestId('dashboards-row').filter({ hasText: title })).toHaveCount(0)
  })
})
