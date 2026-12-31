import { test, expect } from '@playwright/test'
import {
  ACT, ADMIN_EMAIL, ADMIN_PASSWORD, BASE_URL, Made, bearer, docOf, dropPerson, login, loginUI, makePerson, moduleOff, openAs, stamp,
  type Person,
} from './dashboards-crud-support'

// Folder permissions on the screens with three people: an administrator makes a folder's list and narrows it, the owner of a dashboard in it is asked before taking it out, and another cannot open it until given.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise. The list, every
// dashboard and account it makes are deleted at the end.

test.describe('dashboards: folder permissions', () => {
  let admin = ''
  let skip = ''
  let owner: Person | undefined
  let other: Person | undefined
  const made = new Made()
  const run = `e2efold${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    owner = await makePerson(request, admin, 'fp-owner', 'Write')
    other = await makePerson(request, admin, 'fp-other', 'Write')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) {
      await made.sweep(request, admin, run)
      const lists = await request.get('/api/v1/dashboards/folders', { headers: bearer(admin), failOnStatusCode: false })
      for (const f of lists.ok() ? (await lists.json()).folders : []) {
        if (f.path === run) await request.delete(`/api/v1/dashboards/folders/${f.id}`, { headers: bearer(admin) })
      }
    }
    await dropPerson(request, admin, owner)
    await dropPerson(request, admin, other)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('a list narrows, a dashboard is given, and taking it out is asked', async ({ request, browser }) => {
    // three sign-ins and several screens
    test.setTimeout(150_000)
    const doc = docOf(`e2e-${run}`, `E2E ${run}`)
    doc.metadata.folder = run
    const env = await made.dashboard(request, owner!.token, doc, 'shared')
    const id = env.dashboard.metadata.id

    const context = await browser.newContext({ baseURL: BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } })
    const boss = { context, page: await context.newPage() }
    await loginUI(boss.page, ADMIN_EMAIL, ADMIN_PASSWORD)
    await boss.page.goto('/dashboards', ACT)
    await boss.page.getByTestId('dashboards-folder-path').getByText(run).first().click(ACT)
    await boss.page.getByTestId('dashboards-folder-permissions').click(ACT)
    await boss.page.getByTestId('folder-make').click(ACT)
    // "Everyone: Edit" lowered to View narrows nothing wider, so it is not asked
    await boss.page.getByTestId('folder-remove-all').click(ACT)
    await expect(boss.page.getByTestId('folder-no-lines')).toBeVisible(ACT)
    await boss.context.close()

    const theirs = await openAs(browser, other!)
    await theirs.page.goto(`/dashboards/${id}`, ACT)
    await expect(theirs.page.getByTestId('dashboard-edit')).toHaveCount(0)
    const hidden = await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(other!.token), failOnStatusCode: false })
    expect(hidden.status()).toBe(404)

    const mine = await openAs(browser, owner!)
    await mine.page.goto(`/dashboards/${id}`, ACT)
    await mine.page.getByTestId('dashboard-more').click(ACT)
    await mine.page.getByTestId('dashboard-permissions-open').click(ACT)
    await mine.page.getByTestId('principal-search').fill(other!.email)
    await mine.page.getByTestId('principal-search-go').click(ACT)
    await mine.page.getByTestId('principal-picker').getByText(other!.email).first().click(ACT)
    await mine.page.getByTestId('principal-add').click(ACT)
    await mine.page.getByRole('alertdialog').getByRole('button', { name: /Give access/ }).click(ACT)
    await expect(mine.page.getByTestId('permissions-given')).toContainText(other!.email, ACT)

    await theirs.page.goto(`/dashboards/${id}`, ACT)
    await expect(theirs.page.getByText(`E2E ${run}`).first()).toBeVisible(ACT)
    await theirs.context.close()

    await mine.page.goto(`/dashboards/${id}/edit`, ACT)
    await mine.page.getByTestId('editor-tab-settings').click(ACT)
    await mine.page.getByTestId('settings-more').getByText('More', { exact: true }).click(ACT)
    await mine.page.getByTestId('settings-folder').fill('')
    await mine.page.getByTestId('editor-save').click(ACT)
    await mine.page.getByTestId('editor-save-confirm').click(ACT)
    await expect(mine.page.getByRole('alertdialog')).toContainText('more people', ACT)
    await mine.page.getByRole('alertdialog').getByRole('button', { name: /Show to more people/ }).click(ACT)
    await expect(mine.page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`), ACT)
    await mine.context.close()
  })
})
