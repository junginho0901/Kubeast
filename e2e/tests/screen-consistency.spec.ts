import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { test, expect, type Page } from '@playwright/test'

import { GROUND, lowContrast, MODES, settled } from './contrast'
import { footersThatFit, listProblems, listsOnScreen, readExemptions, skippedTables } from './list-guard'
import { sidebarScreens } from './sidebar-screens'

// Every screen the sidebar lists (the admin ones too) and the account page, in each colour mode:
// - a header row (.page-head) whose title and buttons do not fit sends the buttons to the next line instead of pushing
//   the page sideways (MutatingWebhookConfigurations at 1 070 px slid the title under the sidebar), and an AI answer
//   with a long code line or a wide table scrolls inside its box, not the page (AI Chat slid its conversation list
//   under the sidebar);
// - the buttons placed in a header row are btn-primary, and buttons with words on them look the same for one job
//   (a grey Create on the kinds a controller makes, four looks for Delete, three for CSV);
// - text is readable: axe-core's color-contrast rule (WCAG 2.2 SC 1.4.3, 4.5:1 or 3:1 for large text; in high contrast
//   also color-contrast-enhanced, SC 1.4.6, 7:1 or 4.5:1), on the screens
//   and on a stored AI answer with its tool boxes open (prose-invert was white on the light mode's off-white);
// - at 1440×900 a table of rows has a list footer in its card and a page with a list footer does not scroll
//   (list-guard.ts; Access review's tabs once listed 500 accounts down the page and Admin → Users' footer sat two
//   screens down), also on the Silences tab and test2's GPU screens.

const XRW = { 'X-Requested-With': 'XMLHttpRequest' }
const LIST_EXEMPTIONS = readExemptions(JSON.parse(readFileSync(join(__dirname, 'list-guard-exempt.json'), 'utf8')))

// Run from a finally: after a timeout the request context is already ended and this call throws, which would replace
// the test's own error. A session left behind is cleaned by the next run.
async function dropSession(page: Page, sessionId: string) {
  try {
    await page.request.delete(`/api/v1/sessions/${sessionId}?cluster=self`, { headers: XRW, failOnStatusCode: false })
  } catch {
    // the test's own error stands
  }
}

async function screens(page: Page) {
  return [...await sidebarScreens(page), '/account']
}

async function setMode(page: Page, mode: string) {
  // the app's own way: a chosen mode is stored, the default too (utils/colorMode.ts)
  await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
}

async function open(page: Page, path: string, mode: string) {
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}cluster=self`)
  await expect(page.locator('main h1').first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.dataset.colorMode ?? 'default')).toBe(GROUND[mode] ?? mode)
}

// How far the page scrolls past the screen, read again for a moment while it does (a list still coming in).
async function pageOverflow(page: Page): Promise<number> {
  let over = 0
  for (let i = 0; i < 4; i++) {
    over = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
    if (over <= 1) break
    await page.waitForTimeout(500)
  }
  return over
}

// the job of a button with words on it, from the words (English or Korean)
const JOBS: [string, RegExp][] = [
  ['refresh', /^(Refresh|새로고침)$/],
  ['create', /^(Create|New|Add|Register)\b|(생성|추가|등록)$/],
  ['delete', /^(Delete|Remove|Uninstall)\b|삭제/],
  ['export', /^(CSV|JSON|Export CSV|CSV 내보내기)$/],
]

test.describe('every screen in every colour mode', () => {
  test('at 1070 px no screen slides sideways', async ({ page }) => {
    test.setTimeout(300_000)
    await page.setViewportSize({ width: 1070, height: 1000 })
    const slid: string[] = []
    for (const path of await screens(page)) {
      await open(page, path, 'default')
      await page.waitForTimeout(300)
      const r = await page.evaluate(() => {
        const h1 = document.querySelector('main h1')!
        const main = document.querySelector('main')!
        const row = h1.closest('.page-head') ?? h1.parentElement?.parentElement
        const controls = row ? [...row.querySelectorAll('button, a, input, select')].filter((e) => e.getBoundingClientRect().width > 0) : []
        return {
          pageOver: document.documentElement.scrollWidth - innerWidth,
          mainOver: main.scrollWidth - main.clientWidth,
          titleLeft: h1.getBoundingClientRect().left,
          titleOver: h1.scrollWidth - h1.clientWidth, // the title's longest word past its block, under the buttons
          controlsRight: controls.reduce((m, e) => Math.max(m, e.getBoundingClientRect().right), 0),
        }
      })
      if (r.pageOver > 1 || r.mainOver > 1 || r.titleLeft < 50 || r.titleOver > 1 || r.controlsRight > 1071) {
        slid.push(`${path}: page +${r.pageOver}, main +${r.mainOver}, title at ${Math.round(r.titleLeft)} +${r.titleOver}, buttons end ${Math.round(r.controlsRight)}`)
      }
    }
    expect(slid).toEqual([])
  })

  test('at 1070 px an AI answer with a long code line and a wide table scrolls inside its box, not the page', async ({ page }) => {
    await page.setViewportSize({ width: 1070, height: 1000 })
    const title = `e2e-wide-answer-${Date.now().toString(36)}`
    const answer = [
      'The scheduler restarted 51 times; its last lines before the restart:',
      '',
      '```',
      `kubectl -n kube-system logs kube-scheduler-kubeast-b-control-plane --previous --tail=200 ${'--since=1h --timestamps '.repeat(8)}`,
      '```',
      '',
      '| POD | RESTARTS | AGE | NODE | NOMINATED NODE | READINESS GATES | IMAGE |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| kube-controller-manager-kubeast-b-control-plane | 59 (2d5h ago) | 57d | kubeast-b-control-plane | none | none | registry.k8s.io/kube-controller-manager:v1.35.0 |',
    ].join('\n')
    const created = await page.request.post('/api/v1/sessions?cluster=self', { headers: XRW, data: { title } })
    expect(created.ok(), `create session: ${created.status()}`).toBeTruthy()
    const sessionId = withUndo((await created.json()).id as string, (i) => page.request.delete(`/api/v1/sessions/${i}?cluster=self`, { headers: XRW, failOnStatusCode: false }))
    try {
      const saved = await page.request.post(`/api/v1/sessions/${sessionId}/messages?cluster=self`, {
        headers: XRW,
        data: { messages: [{ role: 'user', content: 'why does the scheduler restart?' }, { role: 'assistant', content: answer }] },
      })
      expect(saved.ok(), `save messages: ${saved.status()}`).toBeTruthy()
      await page.goto('/ai-chat?cluster=self')
      // below 1280 px the conversation list is folded behind its toggle
      await page.getByTestId('chat-session-sidebar-toggle').click()
      await page.getByText(title, { exact: true }).first().click()
      const bubble = page.locator('[data-testid="chat-message"][data-message-role="assistant"]').last()
      await expect(bubble.locator('pre').first()).toContainText('--timestamps', { timeout: 20_000 })
      await expect(bubble.locator('table th').first()).toHaveText('POD')
      const r = await page.evaluate(() => {
        const main = document.querySelector('main')!
        const box = [...document.querySelectorAll('main [data-testid="chat-message"][data-message-role="assistant"] > .prose')].pop()!
        const pre = box.querySelector('pre')!
        return {
          codeWiderThanBox: pre.scrollWidth - box.clientWidth,
          pageOver: document.documentElement.scrollWidth - innerWidth,
          mainOver: main.scrollWidth - main.clientWidth,
        }
      })
      // the code line is wider than the answer's box, so the two numbers after it say what they are for
      expect(r.codeWiderThanBox).toBeGreaterThan(1)
      expect(r.pageOver, 'the page scrolls sideways').toBeLessThanOrEqual(1)
      expect(r.mainOver, 'main scrolls sideways').toBeLessThanOrEqual(1)
    } finally {
      await dropSession(page, sessionId)
    }
  })

  test('at 1440×900 a table of rows has its list footer, and a page with a list footer fits the screen', async ({ page }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const found: string[] = []
    for (const screen of await screens(page)) {
      await open(page, screen, 'default')
      await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
      const lists = await page.evaluate(listsOnScreen, { skip: skippedTables(screen, LIST_EXEMPTIONS) })
      const overflow = footersThatFit(screen, lists, LIST_EXEMPTIONS).length > 0 ? await pageOverflow(page) : null
      found.push(...listProblems(screen, lists, LIST_EXEMPTIONS, overflow))
    }
    expect(found, 'lists that grow with the data without pages, and list pages that scroll').toEqual([])
  })

  // The list rule on what the loop above does not open: a tab behind a click (Alerts → Silences) and the GPU screens
  // on test2, the cluster with GPUs (scripts/kind-gpu.sh up; the loop opens self, which has none).
  async function listsAt(page: Page, path: string, label: string): Promise<string[]> {
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
    const lists = await page.evaluate(listsOnScreen, { skip: skippedTables(path, LIST_EXEMPTIONS) })
    const overflow = footersThatFit(path, lists, LIST_EXEMPTIONS).length > 0 ? await pageOverflow(page) : null
    return listProblems(path, lists, LIST_EXEMPTIONS, overflow).map((p) => `${label}: ${p}`)
  }

  test('at 1440×900 the Silences tab keeps the list rule', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/alerts', 'default')
    const tab = page.getByTestId('alert-tab-silences')
    test.skip((await tab.count()) === 0, 'the alert store\'s silences are off (features.alertStore.silences)')
    await tab.click()
    await expect(page.getByTestId('silences-pager'), 'the tab has the list footer').toContainText(/Showing \d+-\d+ of \d+|Showing 0 of 0/, { timeout: 15_000 })
    expect(await listsAt(page, '/alerts', 'Silences tab')).toEqual([])
  })

  test('at 1440×900 the Routing tab keeps the list rule and its text is readable in each mode', async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const found: string[] = []
    // localStorage is the app's origin's: a page of it is open before the first mode is stored
    await page.goto('/?cluster=self')
    for (const mode of MODES) {
      await setMode(page, mode)
      await open(page, '/alerts', mode)
      // the kind kit has the alert store on (features.alertStore): the tab comes once /cluster/features has answered
      const tab = page.getByTestId('alert-tab-routing')
      await expect(tab).toBeVisible({ timeout: 20_000 })
      await tab.click()
      await expect(page.getByTestId('routing-tab')).toBeVisible()
      await expect(page.getByTestId('routing-tree')).toBeVisible({ timeout: 15_000 })
      found.push(...await listsAt(page, '/alerts', `Routing tab (${mode})`))
      found.push(...await lowContrast(page, `Routing tab (${mode})`, '[data-testid="routing-tab"]', undefined, mode))
      // and the answer of a test: its routes, the store's decision, the inhibit rules and silences
      await page.getByTestId('routing-test-alertname').fill('RoutingTabProbe')
      await page.getByTestId('routing-test-labels').fill('kubeast_e2e=store')
      await page.getByTestId('routing-test-run').click()
      await expect(page.getByTestId('routing-explain')).toBeVisible({ timeout: 15_000 })
      found.push(...await lowContrast(page, `Routing tab test (${mode})`, '[data-testid="routing-tab"]', undefined, mode))
    }
    expect(found).toEqual([])
  })

  test('at 1440×900 the GPU screens on test2 keep the list rule', async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const clusters = ((await (await page.request.get('/api/v1/clusters', { headers: XRW })).json()).items ?? []) as { id: string }[]
    test.skip(!clusters.some((c) => c.id === 'test2'), 'test2 is not registered (scripts/add-kind-cluster.sh test2)')
    const found: string[] = []
    for (const path of ['/gpu/dashboard', '/gpu/nodes', '/gpu/pods']) {
      await page.goto(`${path}?cluster=test2`)
      await expect(page.locator('main h1').first()).toBeVisible()
      found.push(...(await listsAt(page, path, 'test2')))
    }
    expect(found, 'lists that grow with the data without pages, and list pages that scroll').toEqual([])
  })

  for (const mode of MODES) {
    test(`${mode}: one filled header button at most, the rest secondary, buttons of one job look alike, text is readable`, async ({ page }) => {
      test.setTimeout(600_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const paths = await screens(page)
      await setMode(page, mode)
      const tooMany: string[] = []
      const neither: string[] = []
      const headerLooks = { primary: new Map<string, string>(), secondary: new Map<string, string>() }
      const jobLooks = new Map<string, Map<string, string>>()
      const seen = new Set<string>()
      const unreadable: string[] = []
      const ran = { enhanced: 0 }
      for (const path of paths) {
        await open(page, path, mode)
        await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
        await settled(page)
        // the buttons placed in the header row itself; a dropdown's or a tab group's buttons sit one level down
        const header = await page.evaluate(() => {
          const head = document.querySelector('main h1')!.closest('.page-head')
          const areas = head ? [...head.children].slice(1) : []
          return areas
            .flatMap((a) => (a.matches('button, a.btn') ? [a] : [...a.children].filter((e) => e.matches('button, a.btn'))))
            .map((b) => ({ text: (b.textContent ?? '').trim().slice(0, 30), role: b.classList.contains('btn-secondary') || b.classList.contains('seed-secondary') ? 'secondary' as const : b.classList.contains('btn-primary') ? 'primary' as const : null, look: `${getComputedStyle(b).backgroundColor} / ${getComputedStyle(b).color}` }))
        })
        for (const b of header) {
          if (b.role) headerLooks[b.role].set(b.look, `${path} "${b.text}"`)
          else neither.push(`${path} "${b.text}"`)
        }
        const filled = header.filter((b) => b.role === 'primary')
        if (filled.length > 1) tooMany.push(`${path}: ${filled.map((b) => `"${b.text}"`).join(', ')}`)
        const worded = await page.locator('main button').evaluateAll((bs) => bs
          .filter((b) => b.getBoundingClientRect().width > 0 && (b.textContent ?? '').trim() !== '')
          // a list's row is named by what it lists: a conversation titled "New chat" is no create button
          .filter((b) => !b.classList.contains('list-row'))
          .map((b) => {
            const s = getComputedStyle(b)
            // a button of a table's row is drawn smaller than one of the page or a section
            const row = !!b.closest('td') && (b.classList.contains('btn-row') || b.classList.contains('btn-row-danger'))
            return { row, text: (b.textContent ?? '').replace(/\s+/g, ' ').trim(), look: `${s.backgroundColor} | ${s.color} | ${s.borderTopColor} ${s.borderTopWidth} | ${s.borderTopLeftRadius} | ${Math.round(b.getBoundingClientRect().height)}px | ${s.fontSize}` }
          }))
        for (const b of worded) {
          const job = JOBS.find(([, re]) => re.test(b.text))?.[0]
          if (!job) continue
          seen.add(job)
          const kind = b.row ? `${job} (row)` : job
          if (!jobLooks.has(kind)) jobLooks.set(kind, new Map())
          jobLooks.get(kind)!.set(b.look, `${path} "${b.text.slice(0, 30)}"`)
        }
        unreadable.push(...(await lowContrast(page, path, undefined, ran, mode)))
      }
      if (mode === 'hc') expect(ran.enhanced, 'color-contrast-enhanced ran on the screens').toBeGreaterThan(0)
      expect(neither, 'header buttons that are neither primary nor secondary').toEqual([])
      expect(tooMany, 'screens with more than one filled primary button in the header').toEqual([])
      for (const [role, looks] of Object.entries(headerLooks)) {
        expect([...looks.keys()], `${role} header buttons by background / text: ${[...looks.values()].join(', ')}`).toHaveLength(1)
      }
      const differing = [...jobLooks].filter(([, byLook]) => byLook.size > 1)
        .map(([job, byLook]) => `${job}: ${[...byLook.entries()].map(([l, w]) => `${w} = ${l}`).join(' · ')}`)
      expect(differing, 'buttons of one job that look different').toEqual([])
      expect(seen.size, 'refresh, create, delete and export buttons were seen').toBe(4)
      expect(unreadable, 'texts below the contrast WCAG asks for').toEqual([])
    })

    test(`${mode}: an AI answer with its tool boxes open is readable`, async ({ page }) => {
      const title = `e2e-contrast-${mode}-${Date.now().toString(36)}`
      const answer = [
        '<details><summary>🔧 k8s_get_resources</summary>',
        '',
        '<p><strong>🔐 Ran as:</strong> <code>admin</code> · groups <code>kubeast:admin</code> · read-only</p>',
        '',
        '<details><summary><strong>🧾 Cluster requests (1)</strong></summary>',
        '',
        '<ul><li><code>GET /api/v1/namespaces/kube-system/pods</code> 200</li></ul>',
        '</details>',
        '',
        '<details><summary><strong>📋 Arguments</strong></summary>',
        '',
        '```json',
        '{"resource_type": "pods", "namespace": "kube-system"}',
        '```',
        '</details>',
        '',
        '<details><summary><strong>📊 Results</strong></summary>',
        '',
        '```',
        'NAME READY STATUS',
        'coredns-1 1/1 Running',
        '```',
        '</details>',
        '</details>',
        '',
        '### kube-system',
        '',
        'There are **2** pods, all `Running` and `1/1` Ready; see [the docs](https://kubernetes.io/docs/).',
        '',
        '| NAME | RESTARTS | AGE |',
        '| --- | --- | --- |',
        '| coredns-1 | **44** (5h ago) | 35d |',
        '| kube-proxy-1 | 1 | 35d |',
      ].join('\n')
      const created = await page.request.post('/api/v1/sessions?cluster=self', { headers: XRW, data: { title } })
      expect(created.ok(), `create session: ${created.status()}`).toBeTruthy()
      const sessionId = withUndo((await created.json()).id as string, (i) => page.request.delete(`/api/v1/sessions/${i}?cluster=self`, { headers: XRW, failOnStatusCode: false }))
      try {
        const saved = await page.request.post(`/api/v1/sessions/${sessionId}/messages?cluster=self`, {
          headers: XRW,
          data: { messages: [{ role: 'user', content: 'pods in kube-system?' }, { role: 'assistant', content: answer }] },
        })
        expect(saved.ok(), `save messages: ${saved.status()}`).toBeTruthy()
        await page.goto('/?cluster=self')
        await setMode(page, mode)
        await page.goto('/ai-chat?cluster=self')
        await page.getByText(title, { exact: true }).first().click()
        const bubble = page.getByTestId('assistant-avatar').locator('..').last()
        await expect(bubble.getByRole('button', { name: /k8s_get_resources/ })).toBeVisible()
        // open every tool box, the nested ones too: the first closed one each time (opening one changes the list)
        const closed = bubble.locator('.md-details:not([data-open]) > .md-summary')
        for (let i = 0; i < 10 && (await closed.count()) > 0; i++) await closed.first().click()
        await expect(closed).toHaveCount(0)
        await expect(bubble.getByText('NAME READY STATUS')).toBeVisible()
        await expect(bubble.locator('table th').first()).toHaveText('NAME')
        const ran = { enhanced: 0 }
        expect(await lowContrast(page, `${mode} answer`, 'main', ran, mode)).toEqual([])
        if (mode === 'hc') expect(ran.enhanced, 'color-contrast-enhanced ran on the answer').toBeGreaterThan(0)
      } finally {
        await dropSession(page, sessionId)
      }
    })
  }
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
