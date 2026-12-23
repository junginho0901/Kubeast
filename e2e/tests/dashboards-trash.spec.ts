import { test, expect } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, stamp, type Person,
} from './dashboards-crud-support'

// The dashboards module's trash: a deleted dashboard is listed for the people who could bring it back, comes back as the
// version it was deleted at, and a restore the service cannot make (its name is taken now) is refused with its reason.
// The routes are read through the API; the trash tab is wired into the Dashboards screen when the lists are merged.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise.

test.describe('dashboards: trash and undelete', () => {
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
    writer = await makePerson(request, admin, 'trash-writer', 'Write')
    reader = await makePerson(request, admin, 'trash-reader', 'Read')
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

  const trashOf = async (request: any, token: string) => (await request.get('/api/v1/dashboards/trash', { headers: bearer(token) })).json()

  test('a deleted dashboard is in the trash and comes back as the version it was deleted at', async ({ request }) => {
    const base = `E2E trash${run}${stamp()}x`
    const name = base.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const env = await made.dashboard(request, writer!.token, docOf(name, base), 'shared')
    const id = env.dashboard.metadata.id
    expect((await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(writer!.token) })).status()).toBe(204)
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(writer!.token) })).status(), 'a deleted dashboard is not read').toBe(404)

    const listed = await trashOf(request, writer!.token)
    expect(listed.keep_days).toBeGreaterThan(0)
    const row = listed.items.find((d: any) => d.id === id)
    expect(row?.title).toBe(base)
    expect(Date.parse(row.purge_at)).toBeGreaterThan(Date.parse(row.deleted_at))

    const back = await request.post(`/api/v1/dashboards/${id}/undelete`, { headers: bearer(writer!.token) })
    expect(back.status(), await back.text()).toBe(200)
    expect((await back.json()).dashboard.metadata.version).toBe(env.dashboard.metadata.version)
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(writer!.token) })).status(), 'read again').toBe(200)
    expect((await trashOf(request, writer!.token)).items.some((d: any) => d.id === id), 'left the trash').toBe(false)
    expect((await request.post(`/api/v1/dashboards/${id}/undelete`, { headers: bearer(writer!.token) })).status(), 'not deleted now').toBe(404)
  })

  test('a person who may not change the dashboard sees no trash row and cannot restore', async ({ request }) => {
    const base = `E2E trash${run}${stamp()}y`
    const name = base.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const id = (await made.dashboard(request, writer!.token, docOf(name, base), 'shared')).dashboard.metadata.id
    await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(writer!.token) })
    expect((await request.get('/api/v1/dashboards/trash', { headers: bearer(reader!.token) })).status(), 'no write anywhere').toBe(403)
    const refused = await request.post(`/api/v1/dashboards/${id}/undelete`, { headers: bearer(reader!.token) })
    expect(refused.status(), await refused.text()).toBe(403)
    expect((await trashOf(request, writer!.token)).items.some((d: any) => d.id === id), 'still in the trash').toBe(true)
    expect((await request.post(`/api/v1/dashboards/${id}/undelete`, { headers: bearer(writer!.token) })).status()).toBe(200)
  })

  test('a name taken since the delete refuses the restore with its reason and leaves it in the trash', async ({ request }) => {
    const base = `E2E trash${run}${stamp()}z`
    const name = base.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const first = (await made.dashboard(request, writer!.token, docOf(name, base), 'shared')).dashboard.metadata.id
    await request.delete(`/api/v1/dashboards/${first}`, { headers: bearer(writer!.token) })
    await made.dashboard(request, writer!.token, docOf(name, `${base} again`), 'shared')
    const refused = await request.post(`/api/v1/dashboards/${first}/undelete`, { headers: bearer(writer!.token) })
    expect(refused.status(), await refused.text()).toBe(409)
    expect((await refused.json()).detail).toContain('name')
    expect((await trashOf(request, writer!.token)).items.some((d: any) => d.id === first)).toBe(true)
  })
})
