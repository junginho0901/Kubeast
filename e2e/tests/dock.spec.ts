import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'

import { runKind } from './kind-names'

// The Dock on `self`: a terminal opened from the Pod drawer or Cluster View stays the same shell across pages and
// while folded, the Taskbar works by keyboard alone, a fourth terminal is refused, a reload leaves no window, and at
// narrow and laptop widths nothing overflows and the floating chat button stays above the Dock. The pods are of this
// run and removed after. Needs image busybox:1.37 on the kind node.

const CLUSTER = 'self'
const STAMP = Date.now().toString(36)
const NS = `e2e-dock-${STAMP}`
const PODS = ['dk-a', 'dk-b', 'dk-c', 'dk-d']
const DRAWER = 'div[class*="fixed"][class*="inset-y-0"][class*="right-0"]'

const EN: unknown = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/i18n/locales/en.json'), 'utf8'))
function tr(key: string, vars: Record<string, string> = {}): string {
  const value = key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), EN)
  if (typeof value !== 'string') throw new Error(`the en catalog has no ${key}`)
  return value.replace(/\{\{(\w+)\}\}/g, (all, k: string) => vars[k] ?? all)
}

const kubeconfig = execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' })
const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-dock-')), 'kubeconfig')
fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
const kubectl = (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()

const windows = (page: Page) => page.locator('[data-dock-window]')
const shown = (page: Page) => page.locator('[data-dock-window]:not([hidden])')
const rows = (page: Page) => shown(page).locator('.xterm-rows')
const tabs = (page: Page) => page.getByRole('toolbar', { name: 'Taskbar' }).locator('[data-dock-tab]')
const focusedTag = (page: Page) => page.evaluate(() => document.activeElement?.tagName)

// another page or object without a reload, which would close the Dock's windows
const go = (page: Page, to: string) => page.evaluate((url) => {
  window.history.pushState({}, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}, to)
const drawerUrl = (pod: string) => `/workloads/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/${pod}`)}`

async function execFromDrawer(page: Page) {
  await page.locator(DRAWER).last().getByTitle(tr('pods.exec.openExec')).first().click({ timeout: 30_000 })
}

async function openShell(page: Page, pod: string) {
  await go(page, drawerUrl(pod))
  await execFromDrawer(page)
  await expect(rows(page)).toContainText(tr('pods.exec.connected'), { timeout: 20_000 })
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const windowButton = (page: Page, i: number, name: string) => windows(page).nth(i).getByRole('button', { name, exact: true })
const splitLine = (page: Page) => page.getByRole('separator', { name: tr('dock.resizeSplit') })
const pinLog = async (page: Page, pod: string) => {
  await go(page, drawerUrl(pod))
  await page.locator(DRAWER).last().getByTestId('log-pin').click({ timeout: 30_000 })
}
const pinDetail = async (page: Page, pod: string) => {
  await go(page, drawerUrl(pod))
  await page.locator(DRAWER).last().getByTestId('detail-pin').click({ timeout: 30_000 })
}

// what the shell says its size is, against the rows its terminal draws
async function sttyMatches(page: Page) {
  const terminal = shown(page).last()
  const drawn = () => terminal.locator('.xterm-rows > div').count()
  // the size goes after the line has rested
  await page.waitForTimeout(800)
  await terminal.locator('.xterm').click()
  await page.keyboard.type('clear; stty size')
  await page.keyboard.press('Enter')
  await expect.poll(async () => Number((await terminal.locator('.xterm-rows').innerText()).match(/^(\d+) (\d+)\s*$/m)?.[1]), { timeout: 10_000 }).toBe(await drawn())
}

async function typeLine(page: Page, line: string) {
  await shown(page).locator('.xterm').click()
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

test.describe('Dock', () => {
  test.beforeAll(() => {
    kubectl(`create namespace ${NS}`)
    for (const pod of PODS) kubectl(`-n ${NS} run ${pod} --image=busybox:1.37 --image-pull-policy=IfNotPresent --restart=Never --command -- sleep 3600`)
    for (const pod of PODS) kubectl(`-n ${NS} wait --for=condition=Ready pod/${pod} --timeout=120s`)
  })

  test.afterAll(() => {
    kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`)
  })

  test('Exec in the Pod drawer opens a shell that stays across pages, folded and asked for again', async ({ page }) => {
    test.setTimeout(150_000)
    await page.goto(drawerUrl('dk-a'))
    await execFromDrawer(page)
    await expect(page.getByTestId('resource-drawer')).toHaveCount(0)
    await expect(rows(page)).toContainText(tr('pods.exec.connected'), { timeout: 20_000 })
    await typeLine(page, 'K=kept-$((40+2))')

    await go(page, `/configuration/configmaps?cluster=${CLUSTER}`)
    await typeLine(page, 'echo "one:$K"')
    await expect(rows(page)).toContainText('one:kept-42', { timeout: 10_000 })

    await shown(page).getByRole('button', { name: tr('dock.minimize'), exact: true }).click()
    await expect(shown(page)).toHaveCount(0)
    await expect(tabs(page).first()).toBeFocused()
    await tabs(page).first().click()
    await expect(shown(page)).toHaveCount(1)
    await tabs(page).first().click()
    await expect(shown(page)).toHaveCount(0)
    await expect(tabs(page).first()).toHaveAttribute('aria-expanded', 'false')
    await expect(tabs(page).first()).toBeFocused()

    await go(page, drawerUrl('dk-a'))
    await execFromDrawer(page)
    await expect(windows(page)).toHaveCount(1)
    await expect(shown(page)).toHaveCount(1)
    await typeLine(page, 'echo "two:$K"')
    await expect(rows(page)).toContainText('two:kept-42', { timeout: 10_000 })

    await page.reload()
    await expect(page.locator('main h1').first()).toBeVisible()
    await expect(windows(page)).toHaveCount(0)
  })

  test('the Taskbar works by keyboard, and a fourth terminal is refused', async ({ page }) => {
    test.setTimeout(180_000)
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
    for (const pod of PODS.slice(0, 3)) await openShell(page, pod)
    await expect(tabs(page)).toHaveCount(3)

    await go(page, drawerUrl('dk-d'))
    await execFromDrawer(page)
    await expect(page.getByTestId('dock-notice')).toContainText(tr('dock.tooManyTerminals', { max: '3' }))
    await expect(windows(page)).toHaveCount(3)
    await go(page, `/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)

    await tabs(page).first().focus()
    await page.keyboard.press('ArrowRight')
    await expect(tabs(page).nth(1)).toBeFocused()
    await page.keyboard.press('End')
    await expect(tabs(page).nth(2)).toBeFocused()
    await page.keyboard.press('Home')
    await expect(tabs(page).first()).toBeFocused()

    await page.keyboard.press('Delete')
    await expect(tabs(page)).toHaveCount(2)
    await expect(tabs(page).first()).toContainText('dk-b')
    await expect(tabs(page).first()).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.press('Delete')
    await expect(tabs(page)).toHaveCount(1)
    await expect(tabs(page).first()).toBeFocused()
    await page.getByRole('button', { name: tr('dock.close', { title: 'Exec dk-b / dk-b (/bin/sh)' }), exact: true }).click()
    await expect(windows(page)).toHaveCount(0)
    await expect.poll(() => focusedTag(page)).toBe('MAIN')
  })

  test('Cluster View’s Exec button opens the shell in the Dock', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto(`/cluster-view?cluster=${CLUSTER}`)
    await page.getByPlaceholder(/Search pod name|Pod 이름/i).fill('dk-a')
    await page.getByTestId('cluster-view-node').locator('button').filter({ hasText: 'dk-a' }).first().click()
    await page.getByRole('tab', { name: tr('clusterView.tabs.exec'), exact: true }).click({ timeout: 20_000 })
    await page.getByRole('button', { name: 'Exec', exact: true }).click()
    await expect(shown(page)).toHaveCount(1)
    await expect(rows(page)).toContainText(tr('pods.exec.connected'), { timeout: 20_000 })
  })

  test('a log pinned from the Pod drawer goes on after Minimize with no line lost or twice', async ({ page }) => {
    test.setTimeout(150_000)
    kubectl(`-n ${NS} run dk-log --image=busybox:1.37 --image-pull-policy=IfNotPresent --restart=Never --command -- sh -c 'i=0; while true; do i=$((i+1)); echo "tick $i"; sleep 1; done'`)
    kubectl(`-n ${NS} wait --for=condition=Ready pod/dk-log --timeout=120s`)
    const streams: URL[] = []
    page.on('request', (r) => { if (r.url().includes('/pods/dk-log/logs/stream')) streams.push(new URL(r.url())) })
    const ticks = async () => [...(await shown(page).getByTestId('pod-log-box').innerText()).matchAll(/tick (\d+)/g)].map((m) => Number(m[1]))

    await page.goto(drawerUrl('dk-log'))
    await page.locator(DRAWER).last().getByTestId('log-pin').click({ timeout: 30_000 })
    await expect(page.getByTestId('resource-drawer')).toHaveCount(0)
    await expect(shown(page).getByTestId('pod-log-box')).toContainText('tick 3', { timeout: 30_000 })
    // open for longer than the 5 seconds under which the log is read from the start again
    await page.waitForTimeout(7_000)
    await shown(page).getByRole('button', { name: tr('dock.minimize'), exact: true }).click()
    await expect(page.getByTestId('pod-log-box')).toHaveCount(0)
    const before = streams.length
    await page.waitForTimeout(8_000)
    expect(streams.length).toBe(before)

    await tabs(page).first().click()
    await expect.poll(() => streams.length).toBe(before + 1)
    expect(Number(streams.at(-1)!.searchParams.get('since_seconds'))).toBeGreaterThan(30)
    expect(streams.at(-1)!.searchParams.get('cluster')).toBe(CLUSTER)
    await expect.poll(async () => (await ticks()).length, { timeout: 30_000 }).toBeGreaterThan(20)
    const seen = await ticks()
    expect(seen).toEqual(Array.from({ length: seen.length }, (_, i) => seen[0] + i))
  })

  test('a detail pinned from the drawer keeps an unsaved YAML, and reads nothing while folded', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto(drawerUrl('dk-b'))
    await page.locator(DRAWER).last().getByTestId('detail-pin').click({ timeout: 30_000 })
    await expect(page.getByTestId('resource-drawer')).toHaveCount(0)
    const detail = shown(page).getByTestId('dock-detail')
    await detail.getByRole('button', { name: 'YAML', exact: true }).click()
    await detail.getByRole('button', { name: tr('common.edit'), exact: true }).click({ timeout: 20_000 })
    await detail.locator('.monaco-editor .view-line').first().click()
    // at the top: the editor draws only the lines in sight, and a new one starts there
    await page.keyboard.press('Home')
    await page.keyboard.type('# kept')
    await page.keyboard.press('Enter')
    await expect(tabs(page).first()).toContainText(tr('dock.unsaved'))

    await shown(page).getByRole('button', { name: tr('dock.minimize'), exact: true }).click()
    await tabs(page).first().click()
    await expect(detail.locator('.monaco-editor .view-lines')).toContainText('# kept', { timeout: 20_000 })
    await page.getByRole('button', { name: tr('dock.close', { title: 'Pod dk-b' }), exact: true }).click()
    await page.getByTestId('confirm-dialog').getByRole('button', { name: tr('common.discard'), exact: true }).click()
    await expect(windows(page)).toHaveCount(0)
  })

  test('Split, Maximize and the sizes: one shell through them all, sized by keyboard', async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
    await openShell(page, 'dk-a')
    await typeLine(page, 'K=kept-$((40+2))')
    const sockets: string[] = []
    page.on('websocket', (ws) => { if (ws.url().includes('/exec/ws')) sockets.push(ws.url()) })
    await openShell(page, 'dk-b')
    await shown(page).getByRole('button', { name: tr('dock.moveToSplit'), exact: true }).click()
    await expect(shown(page)).toHaveCount(2)

    const split = page.getByRole('separator', { name: tr('dock.resizeSplit') })
    const before = (await page.locator('[data-dock-place="split"]:not([hidden])').boundingBox())!.width
    await split.focus()
    await page.keyboard.press('ArrowLeft')
    await expect.poll(async () => (await page.locator('[data-dock-place="split"]:not([hidden])').boundingBox())!.width).toBe(before + 16)
    // the page ends where the Split begins
    const main = (await page.locator('main').boundingBox())!
    expect(main.x + main.width).toBeLessThanOrEqual((await page.locator('[data-dock-place="split"]:not([hidden])').boundingBox())!.x + 0.5)

    const first = page.locator('[data-dock-window]').first()
    await first.getByRole('button', { name: tr('dock.maximize'), exact: true }).click()
    await expect(shown(page)).toHaveCount(1)
    await expect(page.locator('.dock-room')).toHaveAttribute('inert', '')
    await first.getByRole('button', { name: tr('dock.restore'), exact: true }).click()
    await expect(shown(page)).toHaveCount(2)

    // too narrow for a Split: one window, in the Dock, and back with the width
    await page.setViewportSize({ width: 800, height: 600 })
    await expect(shown(page)).toHaveCount(1)
    await expect(split).toHaveCount(0)
    await page.setViewportSize({ width: 1600, height: 900 })
    await expect(shown(page)).toHaveCount(2)
    await first.locator('.xterm').click()
    await page.keyboard.type('echo "one:$K"')
    await page.keyboard.press('Enter')
    await expect(first.locator('.xterm-rows')).toContainText('one:kept-42', { timeout: 10_000 })
    expect(sockets.length).toBe(1)

    await page.keyboard.press('Control+Backquote')
    await expect(page.locator('[data-dock-place="split"] .xterm-helper-textarea')).toBeFocused()
    await page.keyboard.press('Control+Backquote')
    expect(await page.evaluate(() => !document.activeElement?.closest('[data-testid="dock"]'))).toBe(true)
  })

  test('a folded detail window reads nothing of its object', async ({ page }) => {
    test.setTimeout(150_000)
    // a Lease is read again every 5 s while its details are drawn
    const lease = kubectl('-n kube-node-lease get leases -o jsonpath={.items[0].metadata.name}')
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Lease/kube-node-lease/${lease}`)}`)
    await page.locator(DRAWER).last().getByTestId('detail-pin').click({ timeout: 30_000 })
    await expect(shown(page).getByTestId('dock-detail')).toBeVisible()
    const reads: string[] = []
    page.on('request', (r) => { if (r.url().includes(`/leases/${lease}`)) reads.push(r.url()) })
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
    await shown(page).getByRole('button', { name: tr('dock.minimize'), exact: true }).click()
    await expect(shown(page)).toHaveCount(0)
    reads.length = 0
    // five of the list's reads behind, 3 s apart, outlast two of the Lease's
    for (let i = 0; i < 5; i++) await page.waitForResponse((r) => r.url().includes('/pods/page'), { timeout: 30_000 })
    expect(reads).toEqual([])
  })

  for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    test(`at ${size.width}×${size.height} nothing overflows and the chat button stays above the Dock`, async ({ page }) => {
      test.setTimeout(120_000)
      await page.setViewportSize(size)
      await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
      await openShell(page, 'dk-a')
      await go(page, `/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      // a log window too: its toolbar takes much of the Dock's height, and the lines keep some of their own
      await go(page, drawerUrl('dk-a'))
      await page.locator(DRAWER).last().getByTestId('log-pin').click({ timeout: 30_000 })
      expect((await shown(page).getByTestId('pod-log-box').boundingBox())!.height).toBeGreaterThanOrEqual(128)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      // a detail window on its YAML: the editor and the buttons above it are in sight together
      await go(page, drawerUrl('dk-b'))
      await page.locator(DRAWER).last().getByTestId('detail-pin').click({ timeout: 30_000 })
      const detail = shown(page).getByTestId('dock-detail')
      await detail.getByRole('button', { name: 'YAML', exact: true }).click()
      await detail.getByRole('button', { name: tr('common.edit'), exact: true }).click({ timeout: 20_000 })
      await expect(detail.getByRole('button', { name: tr('common.cancel'), exact: true })).toBeInViewport()
      // lower than the Dock itself: it scrolls its own lines
      const editor = detail.locator('.monaco-editor').first()
      await expect(editor).toBeInViewport(size.width === 1280 ? { ratio: 0.9 } : {})
      expect((await editor.boundingBox())!.height).toBeLessThan((await page.getByTestId('dock').boundingBox())!.height)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      const chat = page.getByTestId('floating-chat-toggle')
      if (await chat.count() === 0) return // an install without the AI
      const dock = (await page.getByTestId('dock').boundingBox())!
      const button = (await chat.boundingBox())!
      expect(button.y + button.height).toBeLessThanOrEqual(dock.y)
    })
  }

  const pods = `/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`

  for (const size of [{ width: 390, height: 844 }, { width: 700, height: 800 }]) {
    test(`at ${size.width}px a maximized window leaves the menu to the hand, and a link there ends it`, async ({ page }) => {
      test.setTimeout(120_000)
      await page.setViewportSize(size)
      await page.goto(pods)
      await openShell(page, 'dk-a')
      await go(page, pods)
      await windowButton(page, 0, tr('dock.maximize')).click()
      await page.getByRole('button', { name: tr('layout.openMenu'), exact: true }).click()
      const link = page.locator('#app-sidebar a[href="/cluster/nodes"]')
      // a folded group's links keep a box, so they count as visible: its button says whether it is open
      const group = page.locator('#app-sidebar button[aria-controls="sidenav-group-cluster"]')
      if (await group.getAttribute('aria-expanded') === 'false') await group.click()
      await link.click({ timeout: 10_000 })
      await expect(page).toHaveURL(/\/cluster\/nodes/)
      await expect(page.locator('[data-dock-place="maximized"]')).toHaveCount(0)
      await expect(shown(page)).toHaveCount(1)
    })
  }

  test('a wide maximized window narrowed to 700px gives the menu back, and closing the last one lands on the page', async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(pods)
    await openShell(page, 'dk-a')
    await windowButton(page, 0, tr('dock.maximize')).click()
    await expect(page.locator('#app-sidebar')).toHaveAttribute('inert', '')
    await page.setViewportSize({ width: 700, height: 800 })
    await expect(page.locator('#app-sidebar')).not.toHaveAttribute('inert', '')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: tr('dock.close', { title: 'Exec dk-a / dk-a (/bin/sh)' }), exact: true }).first().focus()
    await page.keyboard.press('Enter')
    await expect(windows(page)).toHaveCount(0)
    await expect.poll(() => focusedTag(page)).toBe('MAIN')
  })

  test('the shell has the size of its window: Dock, Split at two widths, vi and a long line', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto(pods)
    await openShell(page, 'dk-a')
    await sttyMatches(page)
    await windowButton(page, 0, tr('dock.moveToSplit')).click()
    await sttyMatches(page)
    await splitLine(page).focus()
    await page.keyboard.press('Home')
    await sttyMatches(page)

    // a line longer than the window, edited at its start
    const long = 'x'.repeat(150)
    await typeLine(page, `clear; echo ${long}-end | wc -c`)
    await expect(rows(page)).toContainText(String(long.length + 5), { timeout: 10_000 })

    await typeLine(page, 'clear; vi /etc/hosts')
    const drawn = rows(page).locator('> div')
    // vi draws to the last row: its empty lines are tildes
    await expect.poll(async () => (await drawn.allInnerTexts()).at(-2)?.trim(), { timeout: 10_000 }).toBe('~')
    await page.keyboard.type(':q')
    await page.keyboard.press('Enter')
  })

  test.describe('by touch', () => {
    test.use({ hasTouch: true })
    test('the size lines are 24px to take hold of, and a tap goes large and back', async ({ page }) => {
      test.setTimeout(120_000)
      await page.setViewportSize({ width: 1600, height: 900 })
      await page.goto(pods)
      await openShell(page, 'dk-a')
      const line = page.getByRole('separator', { name: tr('dock.resizeDock') })
      expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(24)
      const value = () => line.getAttribute('aria-valuenow')
      const usual = await value()
      await line.tap()
      expect(await value()).toBe(await line.getAttribute('aria-valuemax'))
      await line.tap()
      expect(await value()).toBe(usual)
    })
  })

  for (const [width, sidebar] of [[1280, 'expanded'], [1280, 'collapsed'], [1440, 'expanded']] as const) {
    test(`a Split at ${width}px, sidebar ${sidebar}, leaves no screen scrolling sideways`, async ({ page }) => {
      test.setTimeout(150_000)
      await page.addInitScript((choice) => window.localStorage.setItem('kubeast.sidebar', choice), sidebar)
      await page.setViewportSize({ width, height: 800 })
      await page.goto(pods)
      await openShell(page, 'dk-a')
      await windowButton(page, 0, tr('dock.moveToSplit')).click()
      await expect(page.locator('[data-dock-place="split"]:not([hidden])')).toHaveCount(1)
      for (const to of [pods, `/cluster-view?cluster=${CLUSTER}`, '/dashboards', `/cluster/nodes?cluster=${CLUSTER}`]) {
        await go(page, to)
        await expect(page.locator('main h1').first()).toBeVisible({ timeout: 30_000 })
        await page.waitForTimeout(2_000)
        expect.soft(await sideways(page), to).toBeLessThanOrEqual(0)
      }
    })
  }

  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    test(`at ${size.width}×${size.height} a window keeps its buttons in sight and room for its body`, async ({ page }, info) => {
      test.setTimeout(120_000)
      await page.setViewportSize(size)
      await page.goto(pods)
      await openShell(page, 'dk-a')
      for (const name of [tr('dock.moveToSplit'), tr('dock.maximize'), tr('dock.minimize')]) await expect(windowButton(page, 0, name)).toBeInViewport()
      await info.attach('window', { body: await page.screenshot(), contentType: 'image/png' })
      expect((await shown(page).locator('.xterm').boundingBox())!.height).toBeGreaterThanOrEqual(64)
      expect(await sideways(page)).toBeLessThanOrEqual(0)
    })
  }

  test('the Split is dragged over 5,000 wrapped log lines', async ({ page }, info) => {
    test.setTimeout(180_000)
    kubectl(`-n ${NS} run dk-long --image=busybox:1.37 --image-pull-policy=IfNotPresent --restart=Never --command -- sh -c 'w=$(printf %0400d 0); i=0; while [ $i -lt 5000 ]; do i=$((i+1)); echo "$i $w"; done; sleep 3600'`)
    kubectl(`-n ${NS} wait --for=condition=Ready pod/dk-long --timeout=120s`)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto(drawerUrl('dk-long'))
    await page.locator(DRAWER).last().getByTestId('log-pin').click({ timeout: 30_000 })
    await shown(page).getByTestId('pod-logs-lines').click()
    await page.getByRole('option', { name: /^5,?000 lines$/ }).click()
    await windowButton(page, 0, tr('dock.moveToSplit')).click()
    await expect(shown(page).getByTestId('pod-log-box')).toContainText('5000 0', { timeout: 60_000 })
    const lines = await shown(page).getByTestId('pod-log-box').innerText()
    await info.attach('lines drawn', { body: String(lines.split('\n').length) })
    await page.evaluate(() => {
      const w = window as unknown as { longest: number }
      w.longest = 0
      let at = performance.now()
      const tick = (now: number) => { w.longest = Math.max(w.longest, now - at); at = now; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    const box = (await splitLine(page).boundingBox())!
    const before = Number(await splitLine(page).getAttribute('aria-valuenow'))
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + box.width / 2 - i * 10, box.y + 200)
    await page.mouse.up()
    expect(Number(await splitLine(page).getAttribute('aria-valuenow'))).toBeGreaterThan(before + 150)
    const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest)
    await info.attach('longest frame, ms', { body: String(Math.round(longest)) })
    expect.soft(longest).toBeLessThan(500)
  })

  test('two log and two detail windows read only while shown, however the width goes to and fro', async ({ page }, info) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1600, height: 900 })
    const streams: string[] = []
    let watched = 0
    page.on('request', (r) => { if (r.url().includes('/logs/stream')) streams.push(r.url()) })
    page.on('websocket', (ws) => ws.on('framesent', (f) => { if (String(f.payload).includes('subscribe')) watched++ }))
    await page.goto(pods)
    await pinDetail(page, 'dk-c')
    await pinDetail(page, 'dk-d')
    await pinLog(page, 'dk-a')
    await pinLog(page, 'dk-b')
    await windowButton(page, 3, tr('dock.moveToSplit')).click()
    await expect(shown(page)).toHaveCount(2)
    await page.waitForTimeout(3_000)
    const before = { streams: streams.length, watched }
    for (let i = 0; i < 3; i++) {
      await page.setViewportSize({ width: 900, height: 900 })
      await page.waitForTimeout(1_000)
      await page.setViewportSize({ width: 1600, height: 900 })
      await page.waitForTimeout(1_000)
    }
    await info.attach('reads', { body: JSON.stringify({ before, after: { streams: streams.length, watched } }) })
    // one window to open again for each time the Split comes back
    expect(streams.length - before.streams).toBeLessThanOrEqual(3)
    expect(watched).toBe(before.watched)
  })

  for (const mode of ['default', 'dark', 'light', 'hc']) {
    test(`in the ${mode} colours a size line shows where the focus is, and Ctrl+backtick goes round`, async ({ page }, info) => {
      test.setTimeout(120_000)
      await page.addInitScript((m) => window.localStorage.setItem('kubeast.colorMode', m), mode)
      await page.setViewportSize({ width: 1600, height: 900 })
      await page.goto(pods)
      await openShell(page, 'dk-a')
      const line = page.getByRole('separator', { name: tr('dock.resizeDock') })
      const colour = () => line.evaluate((el) => getComputedStyle(el, '::after').backgroundColor)
      const bare = await colour()
      await line.focus()
      await page.keyboard.press('ArrowUp')
      expect(await colour()).not.toBe(bare)
      await info.attach('focused line', { body: await page.screenshot(), contentType: 'image/png' })
      await page.keyboard.press('Control+Backquote')
      expect(await page.evaluate(() => !document.activeElement?.closest('[data-testid="dock"]'))).toBe(true)
      await page.keyboard.press('Control+Backquote')
      await expect(shown(page).locator('.xterm-helper-textarea')).toBeFocused()
    })
  }
})
