import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, docOf, login, moduleOff, stamp,
} from './dashboards-crud-support'

// The variable editor's two library buttons, which library-variables.spec.ts does not press: "Save as library variable"
// on a variable of the dashboard's own, and "Save changes to library" on a linked one, also after the library variable
// was changed elsewhere. It skips where the dashboards module is off or the service serves no library variables.

test.describe('library variables from the variable editor', () => {
  let admin = ''
  let skip = ''
  let dashId = ''
  const made = new Made()
  const run = `e2evarsave${stamp()}`

  const find = async (request: APIRequestContext) => {
    const res = await request.get(`/api/v1/dashboards/library-variables?q=${run}`, { headers: bearer(admin) })
    const body = await res.json()
    return (body.items ?? []) as { id: string; name: string }[]
  }
  const read = async (request: APIRequestContext, id: string) =>
    (await request.get(`/api/v1/dashboards/library-variables/${id}`, { headers: bearer(admin) })).json()
  const values = async (request: APIRequestContext, id: string): Promise<string[]> =>
    ((await read(request, id)).variable.options ?? []).map((o: { value: string }) => o.value)

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const probe = await request.get('/api/v1/dashboards/library-variables', { headers: bearer(admin) })
    if (probe.status() === 404) {
      skip = 'the dashboards-service of this build serves no library variables (404)'
      return
    }
    dashId = (await made.dashboard(request, admin, docOf(`e2e-${run}`, `E2E variable save ${run}`), 'shared')).dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (!admin || skip) return
    await made.sweep(request, admin, run)
    for (const v of await find(request)) await request.delete(`/api/v1/dashboards/library-variables/${v.id}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const openVariables = async (page: Page) => {
    await page.goto(`/dashboards/${dashId}/edit?cluster=${CLUSTER}`)
    await page.getByTestId('editor-tab-variables').click()
    await expect(page.getByTestId('variables-editor')).toBeVisible({ timeout: 20_000 })
  }

  test('a new variable is saved to the library, then its changes too, and a change made elsewhere stops the save', async ({ page, request }) => {
    test.setTimeout(90_000)
    await openVariables(page)
    await page.getByTestId('variable-add').click()
    const editor = page.getByTestId('variable-editor')
    await page.getByTestId('variable-name').fill(run)
    await page.getByTestId('variable-kind').click()
    await page.getByRole('option', { name: /A list I write/ }).click()
    await page.getByTestId('variable-options').fill('one, two')
    await page.getByTestId('variable-save-as-library').click()
    await expect(editor).toHaveCount(0)
    await expect(page.getByTestId('variable-library-mark')).toBeVisible()
    await expect.poll(async () => (await find(request)).map((v) => v.name)).toEqual([run])
    const id = (await find(request))[0].id
    expect(await values(request, id)).toEqual(['one', 'two'])

    await page.getByTestId('variable-edit').click()
    await expect(page.getByTestId('variable-editor-linked')).toBeVisible()
    await expect(page.getByTestId('variable-editor-save-library')).toHaveCount(0)
    await page.getByTestId('variable-options').fill('one, two, three')
    await expect(page.getByTestId('variable-editor-apply')).toHaveCount(0)
    await page.getByTestId('variable-editor-save-library').click()
    // said first how many dashboards it changes
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(editor).toHaveCount(0)
    await expect.poll(() => values(request, id)).toEqual(['one', 'two', 'three'])

    // changed elsewhere while the window is open: the save is refused and the other change stays
    await page.getByTestId('variable-edit').click()
    await expect(page.getByTestId('variable-options')).toHaveValue(/three/)
    await page.getByTestId('variable-options').fill('mine')
    await expect(page.getByTestId('variable-editor-save-library')).toBeEnabled()
    const now = await read(request, id)
    const res = await request.put(`/api/v1/dashboards/library-variables/${id}`, {
      headers: bearer(admin),
      data: { name: now.name, cluster: now.cluster, visibility: now.visibility, version: now.version, variable: { ...now.variable, options: [{ text: 'theirs', value: 'theirs' }] } },
    })
    expect(res.status(), await res.text()).toBe(200)
    await page.getByTestId('variable-editor-save-library').click()
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(page.getByTestId('variable-editor-error')).toBeVisible()
    await expect(editor).toBeVisible()
    expect(await values(request, id)).toEqual(['theirs'])
  })
})
