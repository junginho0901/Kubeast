import { test, expect } from '@playwright/test'

import {
  ADMIN_EMAIL, ADMIN_PASSWORD, ACT, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, readDoc, stamp, type Person,
} from './dashboards-crud-support'

// Team sharing of a dashboard (W-33): a dashboard of visibility "team" is read by its owner and by the people of the
// teams it names (by team id: a save sends the ids, a read answers {id, name, source}), and by no one else; a person who leaves the team loses it at the next request; only the owner changes
// the teams; a team the Teams list does not have is refused; and the editor offers "Team" only while there are Teams.
// The people are made for the run with the team of each set by an admin, and removed with their team after.

test.describe('Dashboards: team sharing', () => {
  const run = `e2eteam${stamp()}`
  const made = new Made()
  let admin = ''
  let skip = ''
  let owner: Person
  let mate: Person
  let outsider: Person
  const teamA = `${run}-a`
  const teamB = `${run}-b`
  const idA = () => teamIds[0]
  const idB = () => teamIds[1]
  const ref = (id: number, name: string) => ({ id, name, source: 'manual' })
  const teamIds: number[] = []

  const setTeam = (request: any, person: Person, team: string) => request.patch(`/api/v1/auth/admin/users/${person.id}`, { headers: bearer(admin), data: { team } })

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    for (const name of [teamA, teamB]) {
      const res = await request.post('/api/v1/auth/admin/organizations', { headers: bearer(admin), data: { type: 'team', name } })
      expect(res.ok(), `team ${name}: ${await res.text()}`).toBeTruthy()
      teamIds.push(Number((await res.json()).id))
    }
    owner = await makePerson(request, admin, 'owner', 'Write')
    mate = await makePerson(request, admin, 'mate', 'Write')
    outsider = await makePerson(request, admin, 'outsider', 'Read')
    expect((await setTeam(request, owner, teamA)).ok()).toBeTruthy()
    expect((await setTeam(request, mate, teamA)).ok()).toBeTruthy()
    expect((await setTeam(request, outsider, teamB)).ok()).toBeTruthy()
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    for (const p of [owner, mate, outsider]) await dropPerson(request, admin, p)
    for (const id of teamIds) await request.delete(`/api/v1/auth/admin/organizations/${id}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const share = async (request: any, teams: unknown[]) => {
    const tok = `${run}${stamp()}x`
    const res = await request.post('/api/v1/dashboards/', { headers: bearer(owner.token), data: { dashboard: docOf(`e2e-${tok}`, `E2E ${tok}`), visibility: 'team', teams } })
    expect(res.status(), await res.text()).toBe(201)
    const env = await res.json()
    made.track(env.dashboard.metadata.id, owner.token)
    return { id: env.dashboard.metadata.id as string, tok, env }
  }

  test('the owner and the team read it, a person of another team does not', async ({ request }) => {
    const { id, tok, env } = await share(request, [idA()])
    expect(env.visibility).toBe('team')
    expect(env.teams).toEqual([ref(idA(), teamA)])
    expect((await readDoc(request, mate.token, id)).visibility).toBe('team')
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(outsider.token) })).status()).toBe(404)
    expect((await request.get(`/api/v1/dashboards/${id}/scope`, { headers: bearer(outsider.token) })).status()).toBe(404)
    const seen = async (p: Person) => ((await (await request.get(`/api/v1/dashboards/?q=${tok}`, { headers: bearer(p.token) })).json()).items ?? []).length
    expect(await seen(mate)).toBe(1)
    expect(await seen(outsider)).toBe(0)
  })

  test('a person who leaves the team loses it at the next request, and one who joins gets it', async ({ request }) => {
    const { id } = await share(request, [idA()])
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(mate.token) })).status()).toBe(200)
    expect((await setTeam(request, mate, teamB)).ok()).toBeTruthy()
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(mate.token) })).status(), 'left the team').toBe(404)
    expect((await setTeam(request, outsider, teamA)).ok()).toBeTruthy()
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(outsider.token) })).status(), 'joined the team').toBe(200)
    expect((await setTeam(request, mate, teamA)).ok()).toBeTruthy()
    expect((await setTeam(request, outsider, teamB)).ok()).toBeTruthy()
  })

  test('a member saves the content but only the owner changes the teams', async ({ request }) => {
    const { id, env } = await share(request, [idA()])
    const doc = env.dashboard
    doc.metadata.title = `${doc.metadata.title} edited`
    const edited = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(mate.token), data: { dashboard: doc, message: 'a member' } })
    expect(edited.status(), await edited.text()).toBe(200)
    const now = (await edited.json()).dashboard
    expect((await readDoc(request, mate.token, id)).visibility).toBe('team')
    const widen = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(mate.token), data: { dashboard: now, visibility: 'team', teams: [idA(), idB()] } })
    expect(widen.status()).toBe(403)
    const toShared = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(mate.token), data: { dashboard: now, visibility: 'shared' } })
    expect(toShared.status()).toBe(403)
    const byOwner = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(owner.token), data: { dashboard: now, visibility: 'team', teams: [idB()] } })
    expect(byOwner.status(), await byOwner.text()).toBe(200)
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(mate.token) })).status()).toBe(404)
    expect((await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(outsider.token) })).status()).toBe(200)
  })

  test('a team id the Teams list does not have, a team by name, no team and teams with no team visibility are refused', async ({ request }) => {
    const body = (extra: object) => ({ dashboard: docOf(`e2e-${run}${stamp()}`, `E2E ${run}`), ...extra })
    for (const extra of [{ visibility: 'team', teams: [2147483000] }, { visibility: 'team', teams: [teamA] }, { visibility: 'team' }, { visibility: 'shared', teams: [idA()] }]) {
      const res = await request.post('/api/v1/dashboards/', { headers: bearer(owner.token), data: body(extra) })
      expect(res.status(), JSON.stringify(extra)).toBe(400)
    }
  })

  test('the editor offers Team while there are Teams and the teams as checkboxes, and not when there are none', async ({ page, request }) => {
    const choices = await (await request.get('/api/v1/dashboards/teams', { headers: bearer(owner.token) })).json()
    expect(choices.teams).toContainEqual(ref(idA(), teamA))
    expect(choices.mine).toContain(idA())
    await page.goto('/login', ACT)
    await page.locator('input[autocomplete="email"]').first().fill(owner.email, ACT)
    await page.locator('input[type="password"]').first().fill('E2e-dash-pass1!', ACT)
    await page.locator('button[type="submit"]').first().click(ACT)
    await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), undefined, ACT)
    await page.goto('/dashboards/new', ACT)
    await page.getByTestId('settings-visibility-team').click(ACT)
    await expect(page.getByTestId(`settings-team-${idA()}`)).toBeVisible(ACT)
    await page.getByTestId(`settings-team-${idA()}`).check(ACT)
    await expect(page.getByTestId(`settings-team-${idA()}`)).toBeChecked()
    // no Teams: the choice is gone
    await page.route(/\/api\/v1\/dashboards\/teams(\?.*)?$/, (route) => route.fulfill({ json: { teams: [], more: false, mine: [] } }))
    // the first visit left a draft with visibility team in this tab's sessionStorage, which a new goto restores (DashboardEditor.tsx): start the second visit with no draft
    await page.evaluate(() => sessionStorage.clear())
    await page.goto('/dashboards/new', ACT)
    await expect(page.getByTestId('settings-visibility-shared')).toBeVisible(ACT)
    await expect(page.getByTestId('settings-visibility-team')).toHaveCount(0)
  })
})
