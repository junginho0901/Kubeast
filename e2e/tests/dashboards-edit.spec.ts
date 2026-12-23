import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, readDashboard, removeDashboard, stamp } from './dashboards-ui-support'

// The dashboards module's editor: add a panel, change one, move one with the keyboard, save, and a save made at a
// version another save has passed (409). Each test makes its own dashboard through the API and removes it after, and
// reads what the service holds after a save (the document and its versions) rather than trusting the screen.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default"; it skips with the reason
// otherwise. No query result is read: the panels' queries only have to be saved as written.

test.describe('dashboard editor', () => {
  let admin = ''
  let skip = ''
  const made: string[] = []

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const spec = () => ({
    time: { from: 'now-1h', to: 'now' },
    panels: {
      a: { kind: 'timeseries', title: 'Panel A', queries: [prom('A', 'up')] },
      b: { kind: 'stat', title: 'Panel B', queries: [prom('A', 'count(up)', true)] },
    },
    layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 0, y: 8, w: 12, h: 8 }] },
  })

  async function fresh(request: import('@playwright/test').APIRequestContext, label: string) {
    const tag = stamp()
    const made1 = await createDashboard(request, admin, dashboardOf(`e2e-edit-${label}-${tag}`, `E2E edit ${label} ${tag}`, spec()), 'e2e edit')
    made.push(made1.id)
    return { ...made1, tag }
  }

  const edit = async (page: Page, id: string) => {
    await page.goto(`/dashboards/${id}/edit?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('editor-state')).toContainText('Version 1')
  }
  const saveWith = async (page: Page, message: string) => {
    await page.getByTestId('editor-save').click()
    await page.getByTestId('editor-message').fill(message)
    await page.getByTestId('editor-save-confirm').click()
  }

  test('add a panel: the dialog applies it into the layout, Save makes version 2, the view draws three panels', async ({ page, request }) => {
    const { id } = await fresh(request, 'add')
    await edit(page, id)
    await expect(page.getByTestId('layout-box')).toHaveCount(2)
    await page.getByTestId('editor-add-panel').click()
    await page.getByTestId('panel-title').fill('Panel C')
    // a new panel's query starts in the builder; the code box is the builder's other mode
    await page.getByTestId('panel-builder-0-mode-code').click()
    // the code box is a Monaco editor: no input to fill, the text goes in through the editor's own input
    const code = page.getByTestId('panel-builder-0-code')
    await code.locator('.monaco-editor').first().click({ timeout: 30_000 })
    // Monaco reads its keys from the page's user agent (the chromium project's is Windows), not the machine as ControlOrMeta does
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'))
    await page.keyboard.press(mac ? 'Meta+A' : 'Control+A')
    await page.keyboard.insertText('sum(up)')
    await expect(code).toHaveAttribute('data-value', 'sum(up)')
    await page.getByTestId('panel-editor-apply').click()
    await expect(page.getByTestId('layout-box')).toHaveCount(3)
    await expect(page.getByTestId('editor-state')).toContainText('Changes not saved yet.')

    await saveWith(page, 'add panel c')
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`), { timeout: 20_000 })
    await expect(page.getByTestId('dashboard-panel')).toHaveCount(3, { timeout: 20_000 })

    const stored = await readDashboard(request, admin, id)
    expect(stored.dashboard.metadata.version).toBe(2)
    const titles = Object.values(stored.dashboard.spec.panels as Record<string, { title: string; queries?: { expr: string }[] }>)
    const c = titles.find((p) => p.title === 'Panel C')
    expect(c?.queries?.[0].expr).toBe('sum(up)')
    expect(stored.dashboard.spec.layout.items).toHaveLength(3)
    const versions = await (await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(admin) })).json()
    expect(versions.items).toHaveLength(2)
  })

  test('change a panel: the pencil opens its dialog, a new title is saved and the view shows it', async ({ page, request }) => {
    const { id } = await fresh(request, 'rename')
    await edit(page, id)
    await page.locator('[data-testid="layout-box"][data-panel="a"]').getByTestId('layout-edit').click()
    await expect(page.getByTestId('panel-title')).toHaveValue('Panel A')
    await page.getByTestId('panel-title').fill('Panel A renamed')
    await page.getByTestId('panel-editor-apply').click()
    await saveWith(page, 'rename a')
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`), { timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Panel A renamed' })).toBeVisible({ timeout: 20_000 })
    expect((await readDashboard(request, admin, id)).dashboard.spec.panels.a.title).toBe('Panel A renamed')
  })

  test("a query's exemplar toggle is saved with the dashboard and written into the classic export", async ({ page, request }) => {
    const { id } = await fresh(request, 'exemplar')
    await edit(page, id)
    await page.locator('[data-testid="layout-box"][data-panel="a"]').getByTestId('layout-edit').click()
    // the switch is in the query's options, which are folded until opened
    await page.getByTestId('panel-query-options').locator('summary').click()
    const toggle = page.getByTestId('panel-query-exemplar')
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await page.getByTestId('panel-editor-apply').click()
    await saveWith(page, 'exemplars on')
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`), { timeout: 20_000 })

    expect((await readDashboard(request, admin, id)).dashboard.spec.panels.a.queries[0].exemplar).toBe(true)
    const exported = await (await request.get(`/api/v1/dashboards/${id}/export`, { headers: bearer(admin) })).json()
    const panel = (exported.grafana.panels as Array<{ title: string; targets: Array<{ exemplar?: boolean }> }>).find((p) => p.title === 'Panel A')
    expect(panel?.targets[0].exemplar).toBe(true)
  })

  test('move a panel by keyboard: pick up, an arrow, put down moves it; Escape puts it back; the place is saved', async ({ page, request }) => {
    const { id } = await fresh(request, 'move')
    await edit(page, id)
    const box = page.locator('[data-testid="layout-box"][data-panel="a"]')
    const handle = box.getByTestId('layout-move')
    await expect(box).toHaveAttribute('data-place', '0,0,12,8')
    await handle.focus()
    await page.keyboard.press('Space')
    await expect(handle).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Space')
    await expect(box).toHaveAttribute('data-place', '2,0,12,8')

    await page.keyboard.press('Space')
    await page.keyboard.press('ArrowRight')
    await expect(box).toHaveAttribute('data-place', '3,0,12,8')
    await page.keyboard.press('Escape')
    await expect(box).toHaveAttribute('data-place', '2,0,12,8')

    await saveWith(page, 'move a')
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}(\\?|$)`), { timeout: 20_000 })
    const items = (await readDashboard(request, admin, id)).dashboard.spec.layout.items as { panel: string; x: number; y: number }[]
    expect(items.find((i) => i.panel === 'a')).toMatchObject({ x: 2, y: 0 })
    expect(items.find((i) => i.panel === 'b')).toMatchObject({ x: 0, y: 8 })
  })

  test('a save at a version another save has passed is refused: the editor says so, nothing is lost of the other save, Read again loads it', async ({ page, request }) => {
    const { id, tag } = await fresh(request, 'conflict')
    await edit(page, id)
    await page.getByTestId('editor-tab-settings').click()
    await page.getByTestId('settings-title').fill(`Mine ${tag}`)

    const read = await readDashboard(request, admin, id)
    const other = { ...read.dashboard, metadata: { ...read.dashboard.metadata, title: `Other ${tag}` } }
    const put = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(admin), data: { dashboard: other, message: 'the other save' } })
    expect(put.ok(), await put.text()).toBeTruthy()

    await saveWith(page, 'my save')
    await expect(page.getByTestId('editor-conflict')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('editor-conflict')).toContainText(/version 2/)
    const stored = await readDashboard(request, admin, id)
    expect(stored.dashboard.metadata.version).toBe(2)
    expect(stored.dashboard.metadata.title).toBe(`Other ${tag}`)

    await page.getByTestId('editor-read-again').click()
    await expect(page.getByTestId('editor-state')).toContainText('Version 2', { timeout: 20_000 })
    await page.getByTestId('editor-tab-settings').click()
    await expect(page.getByTestId('settings-title')).toHaveValue(`Other ${tag}`)
  })

  test('over the API: a save with the version it was not read at is a 409 naming the version, one with no version a 400', async ({ request }) => {
    const { id } = await fresh(request, 'api')
    const read = await readDashboard(request, admin, id)
    const next = (title: string, doc = read.dashboard) => ({ dashboard: { ...doc, metadata: { ...doc.metadata, title } }, message: 'e2e' })
    const first = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(admin), data: next('first') })
    expect(first.ok(), await first.text()).toBeTruthy()
    const stale = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(admin), data: next('second') })
    expect(stale.status()).toBe(409)
    expect(await stale.text()).toMatch(/is at version 2, not 1/)

    const { version: _dropped, ...noVersion } = read.dashboard.metadata
    const bare = await request.put(`/api/v1/dashboards/${id}`, { headers: bearer(admin), data: { dashboard: { ...read.dashboard, metadata: noVersion }, message: 'e2e' } })
    expect(bare.status()).toBe(400)
    expect(await bare.text()).toContain('metadata.version')
    expect((await readDashboard(request, admin, id)).dashboard.metadata.title).toBe('first')
  })
})
