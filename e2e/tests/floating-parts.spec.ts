import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { test, expect, type Locator, type Page } from '@playwright/test'
import { GROUND, lowContrast, MODES, settled } from './contrast'
import { bearer, createDashboard, dashboardOf, login, prom, removeDashboard, stamp } from './dashboards-ui-support'
import { runKind } from './kind-names'
import { skipUnlessKit } from './kit-flag'
import { turnToRow } from './list-pages'

// The console's floating parts by keyboard, each on a screen that draws one (frontend/src/components/ui): a window
// (Dialog), a question (AlertDialog), a menu (Menu), a message (Snackbar) and the icon rail's panel (SideNavigation), and
// how they come with reduced motion. narrow-sidebar.spec.ts holds the menu window under 768 px and the fold by a person.
// The lists with the Dock open run their own pod (image busybox:1.37 on the kind node), removed after. Else nothing changes on a cluster: Run now is answered in the browser, and the role a question asks about is the run's own.

const EN = JSON.parse(readFileSync(join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))
const focusInside = (box: Locator) => box.evaluate((el) => el.contains(document.activeElement))

// Tab, then Shift+Tab, as many times as the box has stops and two more: the focus is in the box after each
async function tabStaysIn(page: Page, box: Locator) {
  const stops = await box.evaluate((el) => [...el.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]')]
    .filter((e) => e.tabIndex >= 0 && !(e as HTMLButtonElement).disabled && e.getClientRects().length > 0).length)
  expect(stops, 'Tab stops in the box').toBeGreaterThan(1)
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < stops + 2; i++) {
      await page.keyboard.press(key)
      expect(await focusInside(box), `${key} ${i + 1} of ${stops} stops left the box`).toBe(true)
    }
  }
}

test.describe('a window', () => {
  const opener = (page: Page) => page.getByTestId('namespace-create')
  const dialog = (page: Page) => page.getByTestId('namespace-create-dialog')
  async function open(page: Page) {
    await opener(page).focus()
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toBeVisible()
  }

  test.beforeEach(async ({ page }) => {
    await page.goto('/cluster/namespaces?cluster=self')
    await expect(opener(page)).toBeVisible({ timeout: 20_000 })
  })

  test('takes the focus, keeps Tab in, and Escape, its X and Cancel give the focus back to its button', async ({ page }) => {
    for (const close of ['Escape', 'X', 'Cancel']) {
      await open(page)
      await expect(dialog(page)).toHaveAttribute('role', 'dialog')
      await expect(dialog(page)).toHaveAttribute('aria-modal', 'true')
      await expect(dialog(page)).toHaveAccessibleName(EN.namespaces.create.title)
      expect(await focusInside(dialog(page)), 'the focus is in the window as it opens').toBe(true)
      if (close === 'Escape') {
        await tabStaysIn(page, dialog(page))
        await page.keyboard.press('Escape')
      } else {
        await dialog(page).getByRole('button', { name: close === 'X' ? EN.common.close : EN.namespaces.create.cancel, exact: true }).focus()
        await page.keyboard.press('Enter')
      }
      await expect(dialog(page), `closed by ${close}`).toHaveCount(0)
      await expect(opener(page), `the focus after ${close}`).toBeFocused()
    }
  })

  test('closes on a press beside it, and not on a drag that starts inside', async ({ page }) => {
    await open(page)
    await settled(page) // it opens from a larger scale, and a corner measured on the way is outside the window at rest
    const box = (await dialog(page).boundingBox())!
    await page.mouse.move(box.x + 24, box.y + 24)
    await page.mouse.down()
    await page.mouse.move(20, 400, { steps: 4 })
    await page.mouse.up()
    await expect(dialog(page), 'a drag out of the window').toBeVisible()
    await page.mouse.click(20, 400)
    await expect(dialog(page)).toHaveCount(0)
    await expect(opener(page)).toBeFocused()
  })
})

test('a question opens on Cancel, has no X, stays on a press beside it, and Escape answers no', async ({ page, request }) => {
  const headers = bearer(await login(request))
  const name = `e2e-question-${stamp()}`
  const made = await request.post('/api/v1/auth/admin/roles', { headers, data: { name, description: 'floating-parts.spec', permissions: ['menu.dashboard'] } })
  expect(made.ok(), await made.text()).toBeTruthy()
  const id = withUndo((await made.json()).id as number, (i) => request.delete(`/api/v1/auth/admin/roles/${i}`, { headers, failOnStatusCode: false }))
  try {
    await page.goto('/admin/roles')
    const row = page.locator('tr').filter({ hasText: name })
    expect(await turnToRow(page, 'roles-pager', row), `${name} on a page of Roles`).toBe(true)
    const button = page.getByTestId(`role-delete-${name}`)
    await button.focus()
    await page.keyboard.press('Enter')
    const question = page.getByTestId('confirm-dialog')
    await expect(question).toHaveAttribute('role', 'alertdialog')
    await expect(question).toHaveAccessibleName(EN.adminRoles.deleteTitle)
    await expect(question).toHaveAccessibleDescription(EN.adminRoles.deleteConfirm.replace('{{name}}', name))
    await expect(question.getByRole('button', { name: EN.common.cancel, exact: true })).toBeFocused()
    await expect(question.getByRole('button', { name: EN.common.close, exact: true }), 'a question has no X').toHaveCount(0)
    await tabStaysIn(page, question)
    await page.mouse.click(20, 400)
    await page.waitForTimeout(400)
    await expect(question, 'after a press beside it').toBeVisible()
    await page.keyboard.press('Escape')
    await expect(question).toHaveCount(0)
    await expect(button).toBeFocused()
    await expect(row, 'the role is still listed').toHaveCount(1)
  } finally {
    await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers, failOnStatusCode: false })
  }
})

test.describe('a menu', () => {
  const MENUS: { where: string; path: string; button: (page: Page) => Locator }[] = [
    { where: 'a workload\'s row', path: '/workloads/deployments?cluster=self', button: (page) => page.getByTestId('workload-row-menu').first() },
    { where: 'a user\'s role', path: '/admin/users', button: (page) => page.locator('button[data-testid^="user-role-"][aria-haspopup="menu"]:enabled').first() },
  ]
  for (const m of MENUS) {
    test(`${m.where}: arrows, Home, End and a letter move the focus, Escape and Tab close it`, async ({ page }) => {
      await page.goto(m.path)
      const button = m.button(page)
      await expect(button).toBeVisible({ timeout: 30_000 })
      const menu = page.getByRole('menu')
      const items = menu.locator('[role^="menuitem"]')
      const at = () => items.evaluateAll((els) => els.findIndex((el) => el === document.activeElement))
      await button.focus()
      await page.keyboard.press('Enter')
      await expect(menu).toBeVisible()
      await expect(button).toHaveAttribute('aria-expanded', 'true')
      const last = (await items.count()) - 1
      expect(last, 'the menu has rows to move over').toBeGreaterThan(0)
      await expect.poll(at, { message: 'the first row has the focus as it opens' }).toBe(0)
      for (const [key, to] of [['ArrowDown', 1], ['End', last], ['ArrowDown', 0], ['ArrowUp', last], ['Home', 0]] as const) {
        await page.keyboard.press(key)
        expect(await at(), `after ${key}`).toBe(to)
      }
      const words = await items.allInnerTexts()
      await page.keyboard.press(words[last].trim()[0])
      const letter = words[last].trim()[0].toLowerCase()
      expect((await items.nth(await at()).innerText()).trim().toLowerCase().startsWith(letter), `after the letter ${letter}`).toBe(true)
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(button, 'the focus after Escape').toBeFocused()
      await page.keyboard.press('Enter')
      await expect(menu).toBeVisible()
      await page.keyboard.press('Tab')
      await expect(menu, 'after Tab').toHaveCount(0)
      expect(await page.evaluate(() => document.activeElement !== document.body), 'Tab goes on from the button').toBe(true)
      await button.click()
      await expect(menu).toBeVisible()
      await page.mouse.click(700, 8)
      await expect(menu, 'after a press beside it').toHaveCount(0)
    })
  }

  test('a menu is readable and its row under the keyboard is told apart in each mode', async ({ page }) => {
    test.setTimeout(150_000)
    await page.goto('/workloads/deployments?cluster=self')
    const found: string[] = []
    for (const mode of MODES) {
      await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
      await page.reload()
      expect(await page.evaluate(() => document.documentElement.dataset.colorMode ?? 'default')).toBe(GROUND[mode] ?? mode)
      await page.getByTestId('workload-row-menu').first().focus({ timeout: 30_000 })
      await page.keyboard.press('Enter')
      const rows = page.getByRole('menu').locator('[role^="menuitem"]')
      await expect(rows.first()).toBeFocused()
      const look = (n: number) => rows.nth(n).evaluate((el) => { const s = getComputedStyle(el); return `${s.backgroundColor} ${s.outlineStyle} ${s.outlineColor} ${s.boxShadow}` })
      if ((await look(0)) === (await look(1))) found.push(`${mode}: the row with the focus looks like the next one (${await look(0)})`)
      // the menu has come to rest: its opening fades the words in
      await page.waitForTimeout(300)
      found.push(...await lowContrast(page, `a menu (${mode})`, '[role="menu"]', undefined, mode))
    }
    expect(found).toEqual([])
  })
})

test.describe('a list opened in a window', () => {
  test('takes no room of the window: its body is as tall with the list open as closed', async ({ page }) => {
    await page.goto('/?cluster=self')
    await page.getByRole('button', { name: EN.dashboard.quickActions.storage.title }).click()
    const body = page.getByRole('dialog').locator('.dialog-body')
    const height = async () => (await body.boundingBox())!.height
    const namespaces = page.getByTitle(EN.dashboard.storage.namespaceFilter, { exact: true })
    await expect(namespaces).toBeVisible({ timeout: 30_000 })
    // the window opens growing into place: its height is read once it has arrived
    await settled(page)
    const closed = await height()
    await namespaces.click()
    await expect(page.getByRole('menu')).toBeVisible()
    expect(await height(), 'open').toBe(closed)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    expect(await height(), 'closed again').toBe(closed)
  })
})

// The open Dock covers the foot of the page: an open list keeps above it, and its last row is reached by the keys
test.describe('a list with the Dock open', () => {
  const NS = `e2e-floating-${stamp()}`
  const SIZES = [{ width: 390, height: 844 }, { width: 1280, height: 720 }]
  let admin = ''
  let dashboard = ''
  let kubectl = (_args: string) => ''

  test.beforeAll(async ({ request }) => {
    test.setTimeout(180_000)
    const file = join(mkdtempSync(join(tmpdir(), 'e2e-floating-')), 'kubeconfig')
    writeFileSync(file, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
    kubectl = (args) => execSync(`kubectl --kubeconfig ${file} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    kubectl(`create namespace ${NS}`)
    kubectl(`-n ${NS} run shell --image=busybox:1.37 --image-pull-policy=IfNotPresent --restart=Never --command -- sleep 3600`)
    kubectl(`-n ${NS} wait --for=condition=Ready pod/shell --timeout=120s`)
    admin = await login(request)
    const features = await (await request.get('/api/v1/cluster/features?cluster=self', { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards')) return
    const spec = { time: { from: 'now-1h', to: 'now' }, panels: { up: { kind: 'timeseries', title: 'Up', queries: [prom('A', 'up')] } }, layout: { items: [{ panel: 'up', x: 0, y: 0, w: 24, h: 8 }] } }
    const made = dashboardOf(`${NS}-d`, `E2E ${NS}`, spec)
    dashboard = (await createDashboard(request, admin, { ...made, metadata: { ...made.metadata, scope: { cluster: 'self' } } })).id
  })

  test.afterAll(async ({ request }) => {
    if (dashboard) await removeDashboard(request, admin, dashboard)
    kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`)
  })

  // a shell in the Dock, then another page without a reload, which would close it
  async function withDock(page: Page, to: string) {
    await page.goto(`/workloads/pods?cluster=self&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/shell`)}`)
    await page.getByTitle(EN.pods.exec.openExec).first().click({ timeout: 30_000 })
    await expect(page.locator('[data-dock-window]:not([hidden])')).toHaveCount(1)
    await page.evaluate((url) => {
      window.history.pushState({}, '', url)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, to)
  }

  // as it opened: focusing a row may scroll the page and bring a list that hung behind the Dock back into sight
  // The px between the list's end and the Dock: below 0, the Dock covers it
  async function roomAboveDock(page: Page, list: Locator) {
    const top = (await page.locator('[data-dock]').boundingBox())!.y
    const box = (await list.boundingBox())!
    expect(box.y, 'the list starts on the screen').toBeGreaterThanOrEqual(0)
    return top - box.y - box.height
  }

  // End walks to the last row: nothing lies over it
  async function lastRowIsReached(rows: Locator) {
    const last = rows.last()
    await expect.poll(() => last.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }), { message: 'the focused last row is in sight' }).toBe(true)
  }

  for (const size of SIZES) {
    test(`the time zone of a dashboard at ${size.width}×${size.height}`, async ({ page }) => {
      test.setTimeout(90_000)
      await page.setViewportSize(size)
      await withDock(page, `/dashboards/${dashboard || 'none'}?cluster=self`)
      skipUnlessKit('E2E_DASHBOARDS', dashboard ? '' : 'the dashboards module is off for self')
      await page.getByTestId('dashboard-time-range').click()
      // on a narrow screen the popover is a sheet from the foot, which the Dock covers unless it stands on it
      const popover = page.getByTestId('dashboard-time-popover')
      await expect(popover).toBeVisible()
      await settled(page)
      expect(await roomAboveDock(page, popover), 'the panel ends above the Dock').toBeGreaterThanOrEqual(0)
      const zone = page.getByTestId('dashboard-time-zone')
      await zone.focus()
      await page.keyboard.press('Enter')
      const list = page.getByTestId('dashboard-time-popover').getByRole('listbox')
      await expect(list).toBeVisible()
      await page.keyboard.press('End')
      await expect(list.getByRole('option').last()).toBeFocused()
      expect(await roomAboveDock(page, list), 'the list ends above the Dock').toBeGreaterThanOrEqual(0)
      await lastRowIsReached(list.getByRole('option'))
    })

    test(`the namespaces of a list screen at ${size.width}×${size.height}`, async ({ page }) => {
      test.setTimeout(90_000)
      await page.setViewportSize(size)
      await withDock(page, '/configuration/configmaps?cluster=self')
      const button = page.getByRole('button', { name: EN.configMapsPage.allNamespaces }).first()
      await button.click({ timeout: 30_000 })
      const list = page.locator('.picker-panel')
      await expect(list).toBeVisible()
      await expect(list.locator('button.menu-item', { hasText: NS })).toBeAttached()
      expect(await roomAboveDock(page, list), 'the list ends above the Dock').toBeGreaterThanOrEqual(0)
      await list.locator('button.menu-item').last().focus()
      expect(await roomAboveDock(page, list), 'the list still ends above the Dock').toBeGreaterThanOrEqual(0)
      await lastRowIsReached(list.locator('button.menu-item'))
    })
  }
})

// The Split stands over the right of the page. A graph's value box is placed on the window, so at the plot's right end
// it would go under the Split (a row's menu would not: it ends at its button, inside the page)
// cluster default has a Prometheus; self has none, so no graph is drawn there
test.describe('a graph\'s values with the Split open', () => {
  let admin = ''
  let dashboard = ''

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get('/api/v1/cluster/features?cluster=default', { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards')) return
    const id = stamp()
    const spec = { time: { from: 'now-1h', to: 'now' }, panels: { one: { kind: 'timeseries', title: 'One', queries: [prom('A', 'vector(1)')] } }, layout: { items: [{ panel: 'one', x: 0, y: 0, w: 24, h: 8 }] } }
    const made = dashboardOf(`e2e-split-${id}`, `E2E split ${id}`, spec)
    dashboard = (await createDashboard(request, admin, { ...made, metadata: { ...made.metadata, scope: { cluster: 'default' } } })).id
  })

  test.afterAll(async ({ request }) => {
    if (dashboard) await removeDashboard(request, admin, dashboard)
  })

  test('keep left of the Split at the right end of the plot', async ({ page }) => {
    skipUnlessKit('E2E_DASHBOARDS', dashboard ? '' : 'the dashboards module is off for default')
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto('/workloads/pods?cluster=default&namespace=kube-system')
    const name = (await page.locator('tbody tr').filter({ hasText: 'coredns' }).first().locator('td').nth(1).innerText()).trim()
    await page.goto(`/workloads/pods?cluster=default&namespace=kube-system&detail=${encodeURIComponent(`Pod/kube-system/${name}`)}`)
    await page.getByTitle(EN.pods.exec.openExec).first().click({ timeout: 30_000 })
    await page.getByRole('button', { name: EN.dock.moveToSplit, exact: true }).click()
    const split = page.locator('[data-dock-place="split"]:not([hidden])')
    await expect(split).toHaveCount(1)
    await page.evaluate((url) => {
      window.history.pushState({}, '', url)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, `/dashboards/${dashboard}?cluster=default`)
    const plot = page.getByTestId('timeseries-plot').locator('.u-over')
    await expect(plot).toBeVisible({ timeout: 30_000 })
    const area = (await plot.boundingBox())!
    await page.mouse.move(area.x + area.width - 24, area.y + area.height / 2)
    await page.mouse.move(area.x + area.width - 4, area.y + area.height / 2)
    const values = page.getByTestId('timeseries-readout')
    await expect(values).toBeVisible()
    const box = (await values.boundingBox())!
    expect(box.x + box.width, 'the values end before the Split').toBeLessThanOrEqual((await split.boundingBox())!.x)
  })
})

test.describe('a message', () => {
  const message = (page: Page) => page.getByTestId('workload-action-toast')
  // Run now on the fixture CronJob, answered in the browser
  async function runNow(page: Page, answer: { status: number; json: object }) {
    await page.unroute('**/cronjobs/e2e-fixture/**').catch(() => {})
    await page.route('**/cronjobs/e2e-fixture/**', (route) => (route.request().method() === 'POST' ? route.fulfill(answer) : route.fallback()))
    await page.getByTestId('cronjob-run-now').click()
    await page.getByTestId('cronjob-run-now-confirm').click()
    await expect(message(page)).toBeVisible()
  }
  const TAKEN = { status: 200, json: { job_name: 'e2e-stand-in' } }
  const REFUSED = { status: 409, json: { detail: 'e2e stand-in: the server said no' } }

  test.beforeEach(async ({ page }) => {
    await page.goto(`/cluster/namespaces?cluster=self&detail=${encodeURIComponent('CronJob/default/e2e-fixture')}`)
    test.skip(!(await page.getByTestId('cronjob-run-now').waitFor({ timeout: 20_000 }).then(() => true, () => false)), 'the fixture CronJob drawer shows no Run now')
  })

  test('of something done goes by itself, waits under the pointer and with the focus in it, and never takes the focus', async ({ page }) => {
    test.setTimeout(90_000)
    await runNow(page, TAKEN)
    // the bar has no role of its own: the words are said by the status region drawn before them
    await expect(page.getByRole('status').filter({ hasText: 'e2e-stand-in' })).toHaveCount(1)
    await expect(message(page)).toContainText('e2e-stand-in')
    expect(await focusInside(message(page)), 'the message took the focus').toBe(false)
    // SEED keeps one for 4 s
    await expect(message(page), 'gone by itself').toHaveCount(0, { timeout: 6_000 })

    await runNow(page, TAKEN)
    await message(page).hover()
    await page.waitForTimeout(6_000)
    await expect(message(page), 'held by the pointer').toBeVisible()
    await page.mouse.move(700, 8)
    await expect(message(page), 'gone once the pointer left').toHaveCount(0, { timeout: 6_000 })

    await runNow(page, TAKEN)
    const close = message(page).getByRole('button', { name: EN.common.close })
    await close.focus()
    await page.waitForTimeout(6_000)
    await expect(message(page), 'held by the focus').toBeVisible()
    await page.keyboard.press('Enter')
    await expect(message(page), 'closed by its button').toHaveCount(0)
  })

  test('of a refusal is said at once and stays until it is closed, clear of the chat button', async ({ page }) => {
    test.setTimeout(60_000)
    await runNow(page, REFUSED)
    await expect(page.getByRole('alert').filter({ hasText: REFUSED.json.detail })).toHaveCount(1)
    await expect(message(page)).toContainText(REFUSED.json.detail)
    await page.waitForTimeout(6_000)
    await expect(message(page), 'still there 6 s later').toBeVisible()
    const chat = page.getByTestId('floating-chat-toggle')
    if (await chat.isVisible()) {
      const [a, b] = [(await message(page).boundingBox())!, (await chat.boundingBox())!]
      expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height, 'the message lies over the chat button').toBe(false)
    }
    await message(page).getByRole('button', { name: EN.common.close }).click()
    await expect(message(page)).toHaveCount(0)
  })

  test('one is shown at a time, the newer result of the same object in the place of the older', async ({ page }) => {
    await runNow(page, REFUSED)
    await runNow(page, TAKEN)
    await page.waitForTimeout(500)
    await expect(page.locator('.snackbar'), 'messages drawn').toHaveCount(1)
    await expect(message(page)).toContainText('e2e-stand-in')
  })
})

test.describe('the icon rail (768 to 1279 px)', () => {
  const groups = (page: Page) => page.locator('#app-sidebar [data-group]')
  const panel = (page: Page) => page.getByTestId('sidebar-flyout')
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 })
    await page.goto('/workloads/deployments?cluster=self')
    await expect(page.locator('main h1').first()).toBeVisible()
  })

  test('each group is a named button, the page\'s own is marked, and the bar opens and folds by its button', async ({ page }) => {
    const names = await groups(page).evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()))
    expect(names.length).toBeGreaterThan(5)
    expect(names.filter((n) => !n)).toEqual([])
    await expect(page.locator('#app-sidebar [data-group][aria-current]')).toHaveCount(1)
    await expect(page.locator('#app-sidebar [data-group="workloads"]')).toHaveAttribute('aria-current', 'true')
    const fold = page.getByTestId('sidebar-collapse')
    await expect(fold).toHaveAttribute('aria-expanded', 'false')
    await expect(fold).toHaveAccessibleName(EN.ui.sideNav.expand)
    const left = async () => Math.round((await page.locator('main').boundingBox())!.x)
    const narrow = await left()
    await fold.focus()
    await page.keyboard.press('Enter')
    await expect(fold).toHaveAttribute('aria-expanded', 'true')
    await expect(fold, 'the button keeps the focus').toBeFocused()
    await expect.poll(left).toBeGreaterThan(narrow + 150)
    await page.keyboard.press('Enter')
    await expect.poll(left).toBe(narrow)
  })

  test('arrows walk the groups, ArrowRight opens one, and its links take arrows, Home, End and ArrowLeft', async ({ page }) => {
    const group = page.locator('#app-sidebar [data-group="workloads"]')
    await group.focus()
    await page.keyboard.press('ArrowDown')
    await expect(group).not.toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(group).toBeFocused()
    await expect(panel(page), 'walking opens none').toHaveCount(0)
    await page.keyboard.press('ArrowRight')
    await expect(group).toHaveAttribute('aria-expanded', 'true')
    const links = panel(page).locator('a[href]')
    // the page on screen is where the focus lands
    await expect(panel(page).locator('a[aria-current="page"]')).toBeFocused()
    await page.keyboard.press('End')
    await expect(links.last()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(links.first()).toBeFocused()
    await page.keyboard.press('Home')
    await expect(links.first()).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(panel(page)).toHaveCount(0)
    await expect(group).toBeFocused()
    await page.keyboard.press('Enter')
    await links.last().focus()
    const href = (await links.last().getAttribute('href'))!.split('?')[0]
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`${href}(\\?|$)`))
    await expect(panel(page), 'a chosen link closes the panel').toHaveCount(0)
  })

  test('the pointer opens a group\'s panel, may cross to it, and closes it by leaving', async ({ page }) => {
    const group = page.locator('#app-sidebar [data-group="network"]')
    await group.hover()
    await expect(panel(page)).toBeVisible()
    await panel(page).locator('a[href]').first().hover()
    await page.waitForTimeout(500)
    await expect(panel(page), 'under the pointer').toBeVisible()
    await page.mouse.move(900, 500)
    await expect(panel(page)).toHaveCount(0)
  })

  test('the rail and an open panel are readable in each mode', async ({ page }) => {
    test.setTimeout(150_000)
    const found: string[] = []
    for (const mode of MODES) {
      await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
      await page.reload()
      const group = page.locator('#app-sidebar [data-group="workloads"]')
      await group.focus()
      await page.keyboard.press('ArrowRight')
      await expect(panel(page)).toBeVisible()
      await page.waitForTimeout(300)
      found.push(...await lowContrast(page, `the rail's panel (${mode})`, '#app-sidebar', undefined, mode))
    }
    expect(found).toEqual([])
  })
})

test.describe('with reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })
  const motion = (box: Locator) => box.evaluate((el) => {
    const s = getComputedStyle(el)
    return { animation: s.animationName, scale: s.scale, translate: s.translate, opacity: s.opacity }
  })
  const STILL = { animation: 'none', scale: 'none', translate: 'none', opacity: '1' }

  test('a window, a menu and the fold of the sidebar are there at once, with no movement', async ({ page }) => {
    await page.goto('/cluster/namespaces?cluster=self')
    await page.getByTestId('namespace-create').click()
    const dialog = page.getByTestId('namespace-create-dialog')
    await expect(dialog).toBeVisible()
    expect(await motion(dialog)).toEqual(STILL)
    expect(await motion(page.locator('[data-overlay]')), 'the dim layer').toEqual(STILL)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-closing]'), 'nothing is left to fade').toHaveCount(0)
    await expect(dialog).toHaveCount(0)

    await page.goto('/workloads/deployments?cluster=self')
    await page.getByTestId('workload-row-menu').first().click({ timeout: 30_000 })
    expect(await motion(page.getByRole('menu'))).toEqual(STILL)
    await page.keyboard.press('Escape')

    await page.getByTestId('sidebar-collapse').click()
    const slow = await page.locator('#app-sidebar').evaluate((el) => getComputedStyle(el).transitionProperty === 'none' || getComputedStyle(el).transitionDuration.split(',').every((d) => parseFloat(d) === 0))
    expect(slow, 'the sidebar changes its width with no transition').toBe(true)
    // the fold is kept in this browser: leave it as it was
    await page.getByTestId('sidebar-collapse').click()
  })
})

// After a test that did not pass, the undos it registered with withUndo run as well: a test that times out has its
// request context and browser ended before its own finally runs, if it runs at all. Each undo is safe to run twice.
const undos: (() => unknown)[] = []
function withUndo<T>(value: T, undo: (value: T) => unknown): T {
  undos.push(() => undo(value))
  return value
}
test.afterEach(async ({}, testInfo) => {
  const registered = undos.splice(0).reverse()
  if (testInfo.status === 'passed' || testInfo.status === 'skipped') return
  for (const undo of registered) await (async () => undo())().catch(() => undefined)
})
