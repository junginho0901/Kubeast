import { test, expect, type Locator, type Page } from '@playwright/test'
import { aiLayerScreens, clusterFor, prepareScreen, switchedOff, visitUrl } from './ai-layer-screens'
import { turnToRow } from './list-pages'
import { sessionToken } from './session-token'
import { settled } from './contrast'

// The floating chat sends what is on screen (page_context) with each question. These tests stop the request in the
// browser and read that body: no session is created and no model is called.

type Layer = { source: string; summary: string; data?: Record<string, unknown> }
// session: the conversation the question went to (stand-in ids e2e-floating-ctx-1, -2 …)
type PageContext = { path: string; page_type: string; base?: Layer | null; overlays: Layer[]; session?: string }

// Every screen of the sidebar config (ai-layer-screens.ts) but those ai-layer-exempt.json names, on the cluster that
// has what it shows: self (the dev install) for most, default (the second cluster) for the pages that need Kyverno,
// metrics-server or OpenCost. ai-layers-every-screen.spec.ts (opt-in) holds the same screens in refused, failed, not
// served and empty states.
const MENUS: [string, string][] = aiLayerScreens().map((href): [string, string] => [href, clusterFor(href)])

async function captureFloating(page: Page) {
  const sent: PageContext[] = []
  let created = 0
  await page.route(/\/api\/v1\/sessions(\?|$)/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { id: `e2e-floating-ctx-${++created}`, title: 'New Chat', created_at: '', updated_at: '', message_count: 0 } })
      : route.fallback(),
  )
  await page.route(/\/api\/v1\/sessions\/(e2e-floating-ctx-\d+)(\?|$)/, (route) =>
    route.fulfill({ json: { id: 'e2e-floating-ctx', title: 'New Chat', created_at: '', updated_at: '', messages: [] } }),
  )
  await page.route(/\/api\/v1\/ai\/sessions\/(e2e-floating-ctx-\d+)\/floating-chat/, (route) => {
    const session = /sessions\/(e2e-floating-ctx-\d+)\//.exec(route.request().url())?.[1]
    sent.push({ ...route.request().postDataJSON().page_context, session })
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"content":"ok"}\n\ndata: [DONE]\n\n' })
  })
  return sent
}

const remembered = (page: Page) => page.evaluate(() => sessionStorage.getItem('kubest.floatingChat.sessionId'))

// client-side navigation, as a sidebar click does (page.goto would reload the app and its layers)
async function navigate(page: Page, path: string) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

// opens the window if it is closed; the window's code loads on first open, so wait for the input
async function openChat(page: Page) {
  if ((await page.getByTestId('floating-chat-panel').count()) === 0) await page.getByTestId('floating-chat-toggle').click()
  await expect(page.getByTestId('floating-chat-input')).toBeVisible()
}

async function ask(page: Page, sent: PageContext[]): Promise<PageContext> {
  const input = page.getByTestId('floating-chat-input')
  await openChat(page)
  const before = sent.length
  await input.fill('what is on this screen?')
  await input.press('Enter')
  await expect.poll(() => sent.length).toBe(before + 1)
  // Enter does not send while an answer is still coming; the Send button is back when it has ended
  await expect(page.getByTestId('floating-chat-panel').getByRole('button', { name: 'Send' })).toBeVisible()
  return sent[sent.length - 1]
}

// the screen data once the page is shown (a page whose code loads on first open shows after a moment) and has put
// its data there (when the page's data has loaded)
async function askForBase(page: Page, sent: PageContext[], path: string, timeoutMs = 10000): Promise<PageContext> {
  const until = Date.now() + timeoutMs
  let ctx = await ask(page, sent)
  while ((ctx.path !== path || !ctx.base?.summary) && Date.now() < until) {
    await page.waitForTimeout(500)
    ctx = await ask(page, sent)
  }
  return ctx
}

// true when the element at the centre of the locator's box belongs to it (nothing is drawn over it)
async function onTop(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })
}

async function rightEdge(locator: Locator): Promise<number> {
  const box = (await locator.boundingBox())!
  return box.x + box.width
}

// a row that opens the drawer: while the list loads, its first row is the loading row, which opens nothing
const firstPod = (page: Page) => page.locator('main tbody tr.cursor-pointer').first()

test.describe('floating chat screen data', () => {
  test('every menu sends its screen data, on the first visit and when opened again', async ({ page }) => {
    test.setTimeout(600_000)
    const sent = await captureFloating(page)
    await page.goto('/?cluster=self')
    await openChat(page)
    const missing: string[] = []
    for (const visit of ['first', 'again']) {
      for (const [href, cluster] of MENUS) {
        const path = href.split('?')[0]
        if (await switchedOff(page, href, cluster)) { console.log(`${href}: not asked, its chart switch is off on this install`); continue }
        await navigate(page, visitUrl(href, cluster))
        // Advanced Search sends its layer once something is searched
        await prepareScreen(page, href)
        // Cluster Hygiene and Investigations read their reports for a while
        const ctx = await askForBase(page, sent, path, 20000)
        if (ctx.path !== path || !ctx.base?.summary) missing.push(`${visit} ${href} (sent for ${ctx.path})`)
      }
    }
    expect(missing).toEqual([])
  })

  test('over a modal the floating chat is in front; Escape in it closes only the chat and Tab stays in it', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.goto('/?cluster=self')
    await page.getByTestId('stat-namespaces').click()
    const modal = page.locator('div.fixed.inset-0.bg-bg-overlay').first()
    await expect(modal).toBeVisible()

    const toggle = page.getByTestId('floating-chat-toggle')
    expect(await onTop(toggle), 'the floating chat button is above the modal backdrop').toBe(true)
    await toggle.click()
    const panel = page.getByTestId('floating-chat-panel')
    await expect(panel).toHaveCSS('opacity', '1')
    expect(await onTop(panel), 'the floating chat window is above the modal backdrop').toBe(true)
    expect((await ask(page, sent)).path).toBe('/')

    const input = page.getByTestId('floating-chat-input')
    await input.focus()
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab')
      expect(await panel.evaluate((el) => el.contains(document.activeElement)), `Tab ${i + 1} stays in the floating chat`).toBe(true)
    }

    await input.focus()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(modal, 'the modal stays open').toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal, 'Escape outside the chat still closes the modal').toHaveCount(0)
  })

  test('with the detail drawer open the floating chat moves left of it and reads it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const sent = await captureFloating(page)
    await page.goto('/workloads/pods?cluster=self')
    await firstPod(page).click()
    const drawer = page.locator('[data-testid="resource-drawer"]')
    await expect(drawer).toBeVisible()
    await settled(page)
    const drawerLeft = (await drawer.boundingBox())!.x

    const toggle = page.getByTestId('floating-chat-toggle')
    await expect.poll(() => rightEdge(toggle), 'the button moves left of the drawer').toBeLessThanOrEqual(drawerLeft)
    expect(await onTop(toggle)).toBe(true)
    await toggle.click()
    const panel = page.getByTestId('floating-chat-panel')
    await expect(panel).toHaveCSS('opacity', '1')
    expect(await rightEdge(panel), 'the window ends left of the drawer').toBeLessThanOrEqual(drawerLeft)
    expect((await panel.boundingBox())!.x, 'and starts right of the sidebar').toBeGreaterThanOrEqual(256)
    expect((await ask(page, sent)).overlays.map((o) => o.source)).toContain('ResourceDetailDrawer')

    await page.getByTestId('floating-chat-input').focus()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(drawer, 'the drawer stays open').toBeVisible()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect.poll(() => rightEdge(toggle), 'back to the corner').toBeGreaterThan(1400)
  })

  test('a Secret drawer sends its annotations by name and none of its values', async ({ page, request }) => {
    const login = await request.post('/api/v1/auth/login', { data: { email: process.env.E2E_USER_EMAIL || 'admin', password: process.env.E2E_USER_PASSWORD || '' } })
    const headers = { Authorization: `Bearer ${sessionToken(login)}`, 'X-Requested-With': 'XMLHttpRequest' }
    const stamp = Date.now()
    const name = withUndo(`e2e-floating-secret-${stamp}`, (n) => request.delete(`/api/v1/cluster/namespaces/default/secrets/${n}?cluster=self`, { headers }))
    const value = `fake-floating-value-${stamp}`
    const lastApplied = 'kubectl.kubernetes.io/last-applied-configuration'
    const yaml = ['apiVersion: v1', 'kind: Secret', 'metadata:', `  name: ${name}`, '  namespace: default', '  annotations:',
      `    ${lastApplied}: '{"kind":"Secret","stringData":{"conf":"{ value = ${value} }"}}'`, '    e2e-team: shop', 'type: Opaque', 'stringData:', `  conf: ${value}`, ''].join('\n')
    const created = await request.post('/api/v1/cluster/resources/yaml/create?cluster=self', { headers, data: { yaml, namespace: 'default' } })
    expect(created.ok(), await created.text()).toBeTruthy()
    try {
      const sent = await captureFloating(page)
      await page.goto(`/configuration/secrets?cluster=self&namespace=default&detail=Secret/default/${name}`)
      await openChat(page)
      let ctx = await ask(page, sent)
      const layer = () => ctx.overlays.find((o) => o.source === 'SecretInfo')?.data
      await expect.poll(async () => {
        ctx = await ask(page, sent)
        return layer()?.name
      }, 'the drawer registers its layer').toBe(name)
      expect(layer()?.annotations).toEqual(['e2e-team', lastApplied])
      expect(layer()?.data_keys).toEqual(['conf'])
      expect(JSON.stringify(ctx)).not.toContain(value)
      expect(JSON.stringify(ctx)).not.toContain(Buffer.from(value).toString('base64'))
    } finally {
      await request.delete(`/api/v1/cluster/namespaces/default/secrets/${name}?cluster=self`, { headers })
    }
  })

  test('on a screen too narrow for the drawer and the window side by side the chat stays in the corner, in front', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/workloads/pods?cluster=self')
    await firstPod(page).click()
    await expect(page.locator('[data-testid="resource-drawer"]')).toBeVisible()
    const toggle = page.getByTestId('floating-chat-toggle')
    expect(await rightEdge(toggle)).toBeGreaterThan(1240)
    expect(await onTop(toggle)).toBe(true)
  })

  test('reading the drawer down with the wheel hides the chat button until the wheel rests; reading up leaves it shown', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/workloads/pods?cluster=self')
    await firstPod(page).click()
    const drawer = page.locator('[data-testid="resource-drawer"]')
    const body = drawer.locator(':scope > div.overflow-y-auto')
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 20_000, message: 'the drawer has more to read than it shows' }).toBeGreaterThan(400)
    const toggle = page.getByTestId('floating-chat-toggle')
    await expect.poll(() => rightEdge(toggle), 'the button moves left of the drawer').toBeLessThanOrEqual((await drawer.boundingBox())!.x)
    await toggle.evaluate((button) => {
      const seen: { at: number; hidden: boolean }[] = []
      Object.assign(window, { chatButtonSeen: seen })
      new MutationObserver(() => seen.push({ at: performance.now(), hidden: button.classList.contains('pointer-events-none') }))
        .observe(button, { attributes: true, attributeFilter: ['class'] })
    })
    const seen = () => page.evaluate(() => (window as unknown as { chatButtonSeen: { at: number; hidden: boolean }[] }).chatButtonSeen)
    const box = (await drawer.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, 400)
    await page.mouse.wheel(0, 300)
    await expect.poll(async () => (await seen()).map((s) => s.hidden), 'hidden going down, shown again once the wheel rests').toEqual([true, false])
    const [hid, shown] = await seen()
    expect(shown.at - hid.at, 'shown again 0.5 s after the last movement').toBeGreaterThanOrEqual(450)
    expect(await body.evaluate((el) => el.scrollTop)).toBe(300)

    await page.mouse.wheel(0, -100)
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(200)
    await page.waitForTimeout(700)
    expect((await seen()).map((s) => s.hidden), 'reading up leaves it shown').toEqual([true, false])
  })
})

const top = (ctx: PageContext) => ctx.overlays[ctx.overlays.length - 1]

test.describe('floating chat — windows and admin screens', () => {
  test('a window that shows information sends what it shows as the top layer', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.goto('/?cluster=self')
    await page.getByTestId('stat-namespaces').filter({ hasText: /^Namespaces\d+$/ }).click()
    await expect.poll(async () => top(await ask(page, sent))?.source).toBe('ResourceModal')
    const list = top(sent[sent.length - 1])
    const names = (list.data?.visible_items as Array<{ kind: string; name: string }>).map((i) => `${i.kind}/${i.name}`)
    expect(names).toContain('Namespace/kube-system')

    // Escape twice: the chat, then the list window under it
    await page.getByTestId('floating-chat-input').focus()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('floating-chat-panel')).toHaveCount(0)
    await page.getByRole('button', { name: /Check issues/ }).click()
    // the issues are collected when the window opens, which takes a few seconds
    await expect.poll(async () => top(await ask(page, sent))?.source, { timeout: 20000 }).toBe('IssuesModal')
    const issues = top(sent[sent.length - 1])
    // the dev fixtures keep an unschedulable Deployment and a failed Job
    expect(JSON.stringify(issues.data?.visible_items)).toMatch(/e2e-unschedulable|e2e-failing-job/)
  })

  test('a delete confirmation sends the action and its target, above the drawer', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.goto('/configuration/configmaps?cluster=self')
    await page.locator('tbody tr').filter({ has: page.getByText('kube-root-ca.crt', { exact: true }) }).first().click()
    await page.getByRole('button', { name: 'Delete ConfigMap' }).click()
    await expect(page.getByTestId('delete-dialog')).toBeVisible()
    const ctx = await ask(page, sent)
    // the drawer's own layers (the drawer, the ConfigMap section) under the confirmation
    expect(ctx.overlays.map((o) => o.source)).toContain('ResourceDetailDrawer')
    expect(top(ctx).source).toBe('DeleteConfirm')
    expect(top(ctx).data).toMatchObject({ action: 'delete', kind: 'ConfigMap', name: 'kube-root-ca.crt' })

    await page.getByTestId('floating-chat-input').focus()
    await page.keyboard.press('Escape')
    // the closing window stays in the page for its transition; a question typed into it then is lost
    await expect(page.getByTestId('floating-chat-panel')).toHaveCount(0)
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByTestId('delete-dialog')).toHaveCount(0)
    expect(top(await ask(page, sent)).source, 'the closed confirmation is gone from the layers').toBe('ResourceDetailDrawer')
  })

  test('the shared confirm window sends its title and message', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.goto('/configuration/configmaps?cluster=self')
    await page.locator('tbody tr').filter({ has: page.getByText('kube-root-ca.crt', { exact: true }) }).first().click()
    await page.getByRole('button', { name: 'YAML' }).click()
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.locator('.monaco-editor .view-lines').first()
    await expect(editor).toContainText('kube-root-ca.crt')
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' ')
    // leaving the edited YAML tab asks first
    await page.getByRole('button', { name: 'Info' }).click()
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
    const ctx = await ask(page, sent)
    expect(top(ctx).source).toBe('ConfirmDialog')
    expect(top(ctx).data).toMatchObject({ title: 'Unsaved YAML', confirm_label: 'Discard' })
    await page.getByTestId('floating-chat-input').focus()
    await page.keyboard.press('Escape')
    await page.getByTestId('confirm-dialog-ok').click()
  })

  test('admin screens and the account page send nothing; cluster hygiene and investigations send their data', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.goto('/?cluster=self')
    await openChat(page)
    for (const path of ['/admin/users', '/admin/roles', '/admin/audit', '/account']) {
      await navigate(page, path)
      await page.waitForTimeout(1500)
      const ctx = await ask(page, sent)
      expect(ctx.path).toBe(path)
      expect({ base: ctx.base ?? null, overlays: ctx.overlays }, path).toEqual({ base: null, overlays: [] })
    }
    for (const path of ['/cluster/hygiene', '/admin/investigations']) {
      await navigate(page, path)
      const ctx = await askForBase(page, sent, path, 20000)
      expect(ctx.base?.summary, path).toBeTruthy()
    }
  })

  test('a confirmation on an admin screen sends nothing', async ({ page, request }) => {
    const login = await request.post('/api/v1/auth/login', { data: { email: process.env.E2E_USER_EMAIL || 'admin', password: process.env.E2E_USER_PASSWORD || '' } })
    const headers = { Authorization: `Bearer ${sessionToken(login)}`, 'X-Requested-With': 'XMLHttpRequest' }
    const name = withUndo(`E2EFloatingRole${Date.now()}`, async (n) => { const role = ((await (await request.get('/api/v1/auth/roles', { headers })).json()) as Array<{ id: number; name: string }>).find((r) => r.name === n); if (role) await request.delete(`/api/v1/auth/admin/roles/${role.id}`, { headers }) })
    const created = await request.post('/api/v1/auth/admin/roles', { headers, data: { name, description: 'floating-context.spec', permissions: ['menu.dashboard'] } })
    expect(created.ok(), await created.text()).toBeTruthy()
    try {
      const sent = await captureFloating(page)
      await page.goto('/admin/roles')
      // the list pages as many roles as fit the screen; a new role comes last
      expect(await turnToRow(page, 'roles-pager', page.locator('tr').filter({ hasText: name })), `${name} on a page of Roles`).toBe(true)
      await page.locator('tr').filter({ hasText: name }).locator('button[title="Delete"]').click()
      await expect(page.getByTestId('confirm-dialog')).toContainText(name)
      const ctx = await ask(page, sent)
      expect(ctx.overlays, 'the confirmation names a role on an admin screen').toEqual([])
      await page.getByTestId('floating-chat-input').focus()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)
    } finally {
      const roles = (await (await request.get('/api/v1/auth/roles', { headers })).json()) as Array<{ id: number; name: string }>
      const role = roles.find((r) => r.name === name)
      if (role) await request.delete(`/api/v1/auth/admin/roles/${role.id}`, { headers })
    }
  })
})

test.describe('floating chat — a new conversation', () => {
  test('the new chat button left of the input starts a new conversation', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.goto('/?cluster=self')
    await openChat(page)
    const newChat = page.getByTestId('floating-new-chat')
    await expect(newChat, 'nothing to start over before the first question').toHaveCount(0)

    expect((await ask(page, sent)).session).toBe('e2e-floating-ctx-1')
    expect((await ask(page, sent)).session, 'the next question continues it').toBe('e2e-floating-ctx-1')
    const input = (await page.getByTestId('floating-chat-input').boundingBox())!
    const button = (await newChat.boundingBox())!
    expect(button.x + button.width, 'the button sits left of the input').toBeLessThanOrEqual(input.x)

    await newChat.click()
    await expect(newChat).toHaveCount(0)
    expect(await remembered(page)).toBeNull()
    expect((await ask(page, sent)).session, 'the question after it opens a new conversation').toBe('e2e-floating-ctx-2')
  })

  test('a conversation this account cannot open is replaced by a new one', async ({ page }) => {
    const sent = await captureFloating(page)
    await page.addInitScript(() => sessionStorage.setItem('kubest.floatingChat.sessionId', 'e2e-not-this-account'))
    await page.goto('/?cluster=self')
    await openChat(page)
    // session-service answers 404 for a conversation that is not the caller's
    await expect.poll(() => remembered(page)).toBeNull()
    expect((await ask(page, sent)).session).toBe('e2e-floating-ctx-1')
  })
})

test.describe('floating chat — the keyboard shortcut', () => {
  // ⌘/ on a Mac, Ctrl+/ elsewhere, as the page reads its platform (useChatShortcut isMacPlatform: userAgentData.platform,
  // else navigator.platform): the chromium project's Desktop Chrome device says Windows on any host, while Playwright's
  // ControlOrMeta follows the host's OS, so the keys come from the page's own rule
  test('⌘/ or Ctrl+/ opens the chat from a text field with the focus in its input, and closes it with the focus back', async ({ page }) => {
    await page.goto('/admin/users')
    const toggle = page.getByTestId('floating-chat-toggle')
    const mac = await page.evaluate(() => {
      const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
      return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || '')
    })
    const shortcut = mac ? 'Meta+Slash' : 'Control+Slash'
    await expect(toggle).toHaveAttribute('aria-keyshortcuts', shortcut)
    await expect(toggle).toHaveAttribute('title', mac ? 'Open AI Chat (⌘/)' : 'Open AI Chat (Ctrl+/)')

    const field = page.getByTestId('admin-users-search')
    await field.fill('abc')
    await field.press(shortcut)
    const panel = page.getByTestId('floating-chat-panel')
    await expect(panel).toHaveCSS('opacity', '1')
    await expect(page.getByTestId('floating-chat-input'), 'the window opens with the focus in its input').toBeFocused()
    await expect(field, 'the shortcut typed nothing').toHaveValue('abc')

    await page.keyboard.press(shortcut)
    await expect(panel).toHaveCount(0)
    await expect(field, 'the focus is back where it was').toBeFocused()
    await expect(field).toHaveValue('abc')

    // Escape closes it as before, the focus going back the same way
    await page.keyboard.press(shortcut)
    await expect(page.getByTestId('floating-chat-input')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(field).toBeFocused()

    // opened from the page itself, it gives the focus to the button when it closes
    await page.locator('h1').first().click()
    await page.keyboard.press(shortcut)
    await expect(page.getByTestId('floating-chat-input')).toBeFocused()
    await page.keyboard.press(shortcut)
    await expect(panel).toHaveCount(0)
    await expect(toggle).toBeFocused()
  })
})

test.describe('floating chat — signing out', () => {
  // A sign-out ends that sign-in on the server and auth_time is in whole seconds: an admin account of the run signs in
  // and out here, so no token of the shared admin ends with it.
  test.use({ storageState: { cookies: [], origins: [] } })

  test('signing out forgets the tab\'s floating conversation', async ({ page, request }) => {
    const signIn = await request.post('/api/v1/auth/login', { data: { email: process.env.E2E_USER_EMAIL || 'admin', password: process.env.E2E_USER_PASSWORD || '' } })
    expect(signIn.ok()).toBeTruthy()
    const admin = { Authorization: `Bearer ${sessionToken(signIn)}`, 'X-Requested-With': 'XMLHttpRequest' }
    const roles = (await (await request.get('/api/v1/auth/roles', { headers: admin })).json()) as { id: number; name: string }[]
    const email = `e2e-floating-signout-${Date.now().toString(36)}@kubeast.local`
    const password = 'E2e-floating-signout-throwaway-1!'
    const made = await request.post('/api/v1/auth/admin/users', { headers: admin, data: { name: 'E2E floating sign-out', email, password, role_id: roles.find((r) => r.name === 'Admin')!.id } })
    expect(made.status(), await made.text()).toBe(201)
    const id = madeUser((await made.json()).id as string, admin)
    try {
      const login = await page.request.post('/api/v1/auth/login', { data: { email, password } })
      expect(login.ok()).toBeTruthy()
      const sent = await captureFloating(page)
      await page.goto('/?cluster=self')
      await ask(page, sent)
      expect(await remembered(page)).toBe('e2e-floating-ctx-1')

      await page.getByRole('button', { name: 'Log out' }).click()
      await page.waitForURL('**/login')
      expect(await remembered(page)).toBeNull()
    } finally {
      await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: admin, failOnStatusCode: false })
    }
  })
})

// Accounts made by the tests above are deleted after each test as well: a test that times out has its request context
// ended before its own finally runs, so the delete there never reaches the server. A second delete answers 404.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
function madeUser<T>(id: T, headers: Record<string, string>): T {
  madeUsers.push({ id: String(id), headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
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
