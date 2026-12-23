import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, readDashboard, removeDashboard, stamp } from './dashboards-ui-support'

// The editor's whole-document JSON edit (Settings, "Edit the whole document as JSON"): the text is the draft, Check asks
// the service's validate only when it is pressed, Apply puts the text into the draft and Save writes it at the version
// it was read at. Each test makes its own dashboard through the API and removes it after, and reads what the service
// holds rather than trusting the screen. It skips with the reason when the dashboards module is off.

test.describe('dashboard JSON edit', () => {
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
    panels: { a: { kind: 'timeseries', title: 'Panel A', queries: [prom('A', 'up')] } },
    layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }] },
  })

  async function open(page: Page, request: import('@playwright/test').APIRequestContext, label: string) {
    const tag = stamp()
    const title = `E2E json ${label} ${tag}`
    const m = { ...(await createDashboard(request, admin, dashboardOf(`e2e-json-${label}-${tag}`, title, spec()), 'e2e json')), title }
    made.push(m.id)
    await page.goto(`/dashboards/${m.id}/edit?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('editor-tab-settings').click()
    await page.getByTestId('editor-json-open').click()
    await expect(page.getByTestId('json-editor')).toBeVisible()
    await expect(page.getByTestId('json-text').locator('.monaco-editor').first()).toBeVisible({ timeout: 20_000 })
    return m
  }

  // a paste, as a person puts a document in: insertText and typing go through Monaco's type path, which closes the brackets and quotes it sees and leaves stray text at the end
  // (the chromium project grants clipboard-read and clipboard-write, as secret-yaml-masks.spec.ts uses them with Monaco)
  async function replaceText(page: Page, text: string) {
    await page.evaluate((t) => navigator.clipboard.writeText(t), text)
    await page.getByTestId('json-text').locator('.monaco-editor').first().click()
    // Monaco reads its keys from the page's user agent (the chromium project's is Windows), not the machine as ControlOrMeta does
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'))
    await page.keyboard.press(mac ? 'Meta+A' : 'Control+A')
    await page.keyboard.press('Backspace')
    // the old document must be gone before the paste, or the two run together
    await expect.poll(async () => (await currentText(page)).trim()).toBe('')
    await page.keyboard.press('ControlOrMeta+v')
  }
  const currentText = (page: Page) => page.getByTestId('json-text').locator('.view-lines').first().innerText()

  test('a changed title is checked, applied and saved as version 2', async ({ page, request }) => {
    // Monaco draws only the lines in view: a tall window draws the whole document, so the text read back is whole
    await page.setViewportSize({ width: 1440, height: 2400 })
    const m = await open(page, request, 'title')
    const sent: string[] = []
    page.on('request', (r) => { if (r.url().includes('/dashboards/validate')) sent.push(r.url()) })
    // the lines are drawn after the editor is visible: wait until the text read back is the whole document
    await expect.poll(async () => {
      try { JSON.parse((await currentText(page)).replace(/ /g, ' ')); return true } catch { return false }
    }, { timeout: 15_000 }).toBe(true)
    const text = (await currentText(page)).replace(/ /g, ' ')
    expect(text).toContain('"kind": "Dashboard"')
    expect(() => JSON.parse(text), 'the editor drew the whole document').not.toThrow()
    // typing alone asks nothing
    // one line: Monaco indents after each typed new line and closes the brackets typed over several lines, which leaves stray text at the end
    const doc = JSON.parse(text)
    doc.metadata.title = `${m.title} edited`
    await replaceText(page, JSON.stringify(doc))
    expect(sent).toHaveLength(0)
    await page.getByTestId('json-check').click()
    await expect(page.getByTestId('json-valid')).toBeVisible()
    expect(sent).toHaveLength(1)
    await page.getByTestId('json-apply').click()
    await expect(page.getByTestId('json-editor')).toHaveCount(0)
    await expect(page.getByTestId('editor-state')).toContainText('Changes not saved yet.')
    await page.getByTestId('editor-save').click()
    await page.getByTestId('editor-message').fill('json edit')
    await page.getByTestId('editor-save-confirm').click()
    await expect(page).toHaveURL(new RegExp(`/dashboards/${m.id}(\\?|$)`), { timeout: 20_000 })
    const held = await readDashboard(request, admin, m.id)
    expect(held.dashboard.metadata.version).toBe(2)
    expect(held.dashboard.metadata.title).toBe(`${m.title} edited`)
    expect(Object.keys(held.dashboard.spec.panels)).toEqual(['a'])
  })

  test('the service\'s problems are listed and a text that is not JSON is said, with nothing saved', async ({ page, request }) => {
    const m = await open(page, request, 'bad')
    await replaceText(page, '{"metadata":')
    await page.getByTestId('json-check').click()
    await expect(page.getByTestId('json-problems')).toContainText('is not JSON')
    await page.getByTestId('json-apply').click()
    await expect(page.getByTestId('json-editor')).toBeVisible()
    await replaceText(page, '{"apiVersion":"kubeast.io/dashboards/v1alpha1","kind":"Dashboard","metadata":{"name":"x","title":"X","scope":{"cluster":"*"}},"spec":{"panels":{"a":{"kind":"nope"}},"layout":{"items":[]}}}')
    await page.getByTestId('json-check').click()
    await expect(page.getByTestId('json-problems')).toBeVisible()
    await page.getByTestId('json-editor').getByRole('button', { name: 'Cancel' }).click()
    const held = await readDashboard(request, admin, m.id)
    expect(held.dashboard.metadata.version).toBe(1)
  })

  // Explore's query box binds its keys to its own editor: after a visit to Explore (no reload), Enter in this editor
  // still adds a line, and Explore's Enter does not run a query that is gone.
  test('Enter in the JSON editor adds a line after a visit to Explore', async ({ page, request }) => {
    const tag = stamp()
    const m = await createDashboard(request, admin, dashboardOf(`e2e-json-keys-${tag}`, `E2E json keys ${tag}`, spec()), 'e2e json')
    made.push(m.id)
    await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus' })}`)
    await expect(page.getByTestId('explore-query').locator('.monaco-editor').first()).toBeVisible({ timeout: 30_000 })
    // a client-side move, so the page and its Monaco stay
    await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')) }, `/dashboards/${m.id}/edit?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('editor-tab-settings').click()
    await page.getByTestId('editor-json-open').click()
    await expect(page.getByTestId('json-text').locator('.view-line').first()).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('json-text').locator('.monaco-editor').first().click()
    // the end of the clicked line is the same key on a Mac and elsewhere; the line Enter adds is judged by its text, which stays in view
    await page.keyboard.press('End')
    const lines = async () => (await currentText(page)).replace(/ /g, ' ').split('\n')
    const before = (await lines()).filter((l) => l.trim() === 'zz').length
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('zz')
    await expect.poll(async () => (await lines()).filter((l) => l.trim() === 'zz').length).toBe(before + 1)
  })
})
