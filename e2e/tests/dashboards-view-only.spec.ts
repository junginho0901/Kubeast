import { test, expect } from '@playwright/test'
import {
  ACT, ADMIN_EMAIL, ADMIN_PASSWORD, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, openAs, readDoc, stamp,
  type Person,
} from './dashboards-crud-support'

// "View only" with two people who may write dashboards on the cluster: the owner turns it on in the editor's settings,
// the other reads the dashboard with the mark and a copy, has no control that would change it, and is led back from the
// edit address.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise. Every dashboard and
// account it makes is deleted at the end.

test.describe('dashboards: view only for others', () => {
  let admin = ''
  let skip = ''
  let owner: Person | undefined
  let other: Person | undefined
  const made = new Made()
  const run = `e2edash${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    owner = await makePerson(request, admin, 'vo-owner', 'Write')
    other = await makePerson(request, admin, 'vo-other', 'Write')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    await dropPerson(request, admin, owner)
    await dropPerson(request, admin, other)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('another writer reads it and copies it, and changes it by no control or address', async ({ request, browser }) => {
    // two sign-ins and six screens
    test.setTimeout(90_000)
    const env = await made.dashboard(request, owner!.token, docOf(`e2e-${run}`, `E2E ${run}`), 'shared')
    const id = env.dashboard.metadata.id

    const mine = await openAs(browser, owner!)
    await mine.page.goto(`/dashboards/${id}/edit`, ACT)
    await mine.page.getByTestId('editor-tab-settings').click(ACT)
    await mine.page.getByTestId('settings-access-view').click(ACT)
    await mine.page.getByTestId('editor-save').click(ACT)
    await mine.page.getByTestId('editor-save-confirm').click(ACT)
    await expect(mine.page.getByTestId('dashboard-view-only')).toBeVisible(ACT)
    await expect(mine.page.getByTestId('dashboard-edit')).toBeVisible(ACT)
    await mine.context.close()

    const theirs = await openAs(browser, other!)
    await theirs.page.goto(`/dashboards/${id}`, ACT)
    await expect(theirs.page.getByTestId('dashboard-view-only')).toBeVisible(ACT)
    await expect(theirs.page.getByTestId('dashboard-save-copy')).toBeVisible(ACT)
    await expect(theirs.page.getByTestId('dashboard-edit')).toHaveCount(0)

    await theirs.page.goto(`/dashboards/${id}/edit`, ACT)
    await expect(theirs.page.getByTestId('dashboard-view-only-sent-back')).toBeVisible(ACT)
    await expect(theirs.page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`))

    await theirs.page.goto(`/dashboards/${id}/history`, ACT)
    await expect(theirs.page.getByTestId('history-view-only')).toBeVisible(ACT)
    await expect(theirs.page.getByTestId('history-row').first()).toBeVisible(ACT)
    await expect(theirs.page.getByTestId('history-restore')).toHaveCount(0)

    const refused = await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(other!.token), failOnStatusCode: false })
    expect(refused.status()).toBe(403)
    expect((await refused.json()).code).toBe('dashboard_view_only')

    await theirs.page.goto(`/dashboards/${id}`, ACT)
    await theirs.page.getByTestId('dashboard-save-copy').click(ACT)
    await expect(theirs.page).not.toHaveURL(new RegExp(id), ACT)
    await expect(theirs.page.getByTestId('dashboard-edit')).toBeVisible(ACT)
    const copy = /\/dashboards\/([0-9a-f-]{36})/.exec(theirs.page.url())![1]
    made.track(copy, other!.token)
    expect((await readDoc(request, other!.token, copy)).visibility).toBe('private')
    await theirs.context.close()
  })
})
