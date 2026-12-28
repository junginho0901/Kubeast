import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'
import { pagerRange, readEveryPage } from './list-pages'

import { turnToRow } from './list-pages'
import { ADMIN_EMAIL, ADMIN_PASSWORD, bearer, login, stamp } from './dashboards-crud-support'
import { runKind } from './kind-names'

// Usability and routes from the 2026-10 re-QA (PR-9c): old routes open the current screens, the sidebar groups by
// scope, Resource Graph opens on a namespace, a list keeps its footer and says why it is empty, the open drawer is
// in the URL, and the small fixes on User Management, Change History, Helm history, the PV drawer, the YAML status
// line and the Audit target column; from the second re-QA, the ReplicaSet drawer without an up-to-date count and the
// shared footer on the admin tables. Runs against `self` (the kind cluster itself).

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-usability-routes-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')

const DRAWER = '[data-testid="resource-drawer"]'

async function search(page: Page, text: string) {
  await page.getByPlaceholder(/search|검색/i).first().fill(text)
}

test.describe('Usability and routes', () => {
  test('old routes open the current screens', async ({ page }) => {
    await page.goto('/namespaces')
    await expect(page).toHaveURL(/\/cluster\/namespaces$/)
    await expect(page.locator('nav a[href="/cluster/namespaces"]')).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('nav a[href="/cluster/namespaces"]')).toHaveClass(/bg-bg-neutral-weak/)
    await page.goto('/resources/default')
    await expect(page).toHaveURL(/\/workloads\/pods$/)
    await page.goto('/network/default')
    await expect(page).toHaveURL(/\/network\/services$/)
    await page.goto('/topology/default')
    await expect(page).toHaveURL(/\/cluster\/resource-graph\?namespace=default$/)
  })

  test('the sidebar groups by scope', async ({ page }) => {
    await page.goto('/')
    const groupOf = (href: string) => page.locator(`nav a[href="${href}"]`).evaluate((a) =>
      // the group is the nav's direct child: an item's own wrapper (Layout.tsx, 7c5e2ac06) has the same classes and is met first by a class match
      a.closest('[data-testid="sidebar-nav"] > div')?.querySelector(':scope > button')?.textContent?.trim().toLowerCase())
    for (const href of ['/cluster/resourcequotas', '/cluster/limitranges', '/cluster/leases']) expect(await groupOf(href)).toBe('configuration')
    for (const href of ['/cluster/priorityclasses', '/cluster/runtimeclasses', '/cluster/mutatingwebhookconfigurations']) expect(await groupOf(href)).toBe('cluster')
    expect(await groupOf('/cluster/search')).toBe('core')
  })

  test('Resource Graph opens on a namespace instead of an empty screen', async ({ page }) => {
    await page.goto('/cluster/resource-graph?cluster=self')
    await expect(page.locator('.react-flow').first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(/Select a namespace from the dropdown|드롭다운에서 Namespace를 선택하세요/)).toHaveCount(0)
  })

  test('a list keeps its footer with no rows and says why it is empty', async ({ page }) => {
    await page.goto('/configuration/configmaps?cluster=self')
    const pager = page.getByTestId('list-pager')
    await expect(pager).toContainText(/Showing 1-|개 중 1-/, { timeout: 15_000 })
    await search(page, 'zz-no-such-configmap-9c')
    await expect(page.locator('main tbody td').first()).toHaveText(/No results found\.|검색 결과가 없습니다\./)
    await expect(pager).toContainText(/Showing 0 of 0|0개 중 0 표시/)
  })

  test('the open drawer is in the URL: a reload opens it again, closing removes it', async ({ page }) => {
    await page.goto('/configuration/configmaps?cluster=self')
    await search(page, 'kube-root-ca.crt')
    await page.getByRole('cell', { name: 'kube-root-ca.crt', exact: true }).first().click()
    const drawer = page.locator(DRAWER).last()
    await expect(drawer).toContainText('kube-root-ca.crt', { timeout: 15_000 })
    await expect(page).toHaveURL(/[?&]detail=ConfigMap%2F[^&%]+%2Fkube-root-ca\.crt/)
    await page.reload()
    await expect(page.locator(DRAWER).last()).toContainText('kube-root-ca.crt', { timeout: 15_000 })
    await page.keyboard.press('Escape')
    await expect(page.locator(DRAWER)).toHaveCount(0)
    expect(page.url()).not.toContain('detail=')
    expect(page.url()).toContain('cluster=self')
  })

  test('a shared drawer link opens it; a PV node affinity reads as kubectl describe prints it', async ({ page }) => {
    const pv = kubectl(`get pv -o jsonpath='{range .items[?(@.spec.nodeAffinity)]}{.metadata.name}{"\\n"}{end}'`).split('\n')[0]
    test.skip(!pv, 'no PersistentVolume with a node affinity on self')
    await page.goto(`/storage?tab=pvs&cluster=self&detail=PersistentVolume/${pv}`)
    const drawer = page.locator(DRAWER).last()
    await expect(drawer).toContainText(pv, { timeout: 15_000 })
    await expect(drawer).toContainText(/Term 0: kubernetes\.io\/hostname in \[/)
  })

  test('a ReplicaSet drawer has no up-to-date count; a Deployment drawer shows the one kubectl reads', async ({ page }) => {
    const rs = kubectl(`-n kube-system get rs -o jsonpath='{.items[0].metadata.name}'`)
    await page.goto(`/workloads/replicasets?cluster=self&detail=ReplicaSet/kube-system/${rs}`)
    const rsDrawer = page.locator(DRAWER).last()
    await expect(rsDrawer).toContainText(rs, { timeout: 15_000 })
    await expect(rsDrawer).toContainText(/Desired|목표/)
    await expect(rsDrawer.getByText(/^(Up to date|Updated|최신)$/)).toHaveCount(0)

    const updated = kubectl(`-n kube-system get deploy coredns -o jsonpath='{.status.updatedReplicas}'`)
    await page.goto('/workloads/deployments?cluster=self&detail=Deployment/kube-system/coredns')
    const row = page.locator(DRAWER).last().locator('div').filter({ has: page.getByText(/^(Up to date|최신)$/) }).last()
    await expect(row).toContainText(updated, { timeout: 15_000 })
  })

  test('the admin tables keep the shared footer, with the totals the API gave', async ({ page }) => {
    const usage = page.waitForResponse((r) => r.url().includes('/api/v1/auth/admin/ai-usage?'))
    await page.goto('/admin/ai-usage')
    const rows = (((await (await usage).json()).rows ?? []) as unknown[]).length
    await expect(page.getByTestId('ai-usage-pager')).toContainText(rows ? new RegExp(`of ${rows}(?!\\d)|^${rows}개 중`) : /Showing 0 of 0|0개 중 0/, { timeout: 15_000 })

    const audit = page.waitForResponse((r) => r.url().includes('/api/v1/auth/admin/audit-logs?'))
    await page.goto('/admin/audit')
    const total = (await (await audit).json()).total as number
    await expect(page.getByTestId('audit-pager')).toContainText(new RegExp(`of ${total}(?!\\d)|^${total}개 중`), { timeout: 15_000 })

    const recordings = page.waitForResponse((r) => r.url().includes('/api/v1/cluster/recordings?'))
    await page.goto('/admin/session-recordings')
    const counted = Number((await recordings).headers()['x-kubeast-total'])
    await expect(page.getByTestId('recordings-pager')).toContainText(counted ? new RegExp(`of ${counted}(?!\\d)|^${counted}개 중`) : /Showing 0 of 0|0개 중 0/, { timeout: 15_000 })
  })

  test('an Idle workload is neutral, not a warning', async ({ page }) => {
    const idle = kubectl(`get rs -A --no-headers`).split('\n').map((l) => l.split(/\s+/)).find((c) => c[2] === '0')
    test.skip(!idle, 'no ReplicaSet scaled to zero on self')
    await page.goto('/workloads/replicasets?cluster=self')
    await search(page, idle![1])
    const badge = page.locator('main tbody tr').filter({ hasText: idle![1] }).first().locator('.badge')
    await expect(badge).toHaveText(/^(Idle|유휴)$/, { timeout: 15_000 })
    await expect(badge).toHaveClass(/badge-neutral/)
  })

  test('User Management: search, a footer, and the own account without a delete button', async ({ page }) => {
    await page.goto('/admin/users')
    await expect(page.getByTestId('admin-users-pager')).toBeVisible({ timeout: 15_000 })
    const self = page.getByTestId('admin-users-self')
    // the list shows as many rows as fit: with the test accounts of a long run the signed-in one can be on a later page
    expect(await turnToRow(page, 'admin-users-pager', self), 'the own account is on one of the pages').toBe(true)
    await expect(self).toHaveCount(1)
    expect(await self.getAttribute('title')).toMatch(/own account|자기 자신/)
    await page.getByTestId('admin-users-search').fill('zz-nobody-9c')
    await expect(page.locator('main tbody td').first()).toHaveText(/No results found\.|검색 결과가 없습니다\./)
  })

  test('Change History counts what it lists: events and rollouts', async ({ page }) => {
    await page.goto('/timeline?cluster=self')
    const count = page.getByTestId('timeline-count')
    await expect(count).toBeVisible({ timeout: 20_000 })
    const [rows, events, rollouts] = ((await count.innerText()).match(/\d+/g) ?? []).map(Number)
    expect(rows).toBe(events + rollouts)
  })

  test('Helm history lists the newest revision first', async ({ page }) => {
    await page.goto('/helm/releases/kubeast/kubeast?cluster=self')
    await page.getByRole('button', { name: /^(History|이력)$/ }).first().click()
    const first = page.locator('main table tbody tr td:first-child')
    await expect(first.nth(1)).toBeVisible({ timeout: 15_000 })
    // a page at a time: the newest first over every page, each revision once, as many as the footer counts
    const revisions = (await readEveryPage(page, 'helm-history-pager', () => first.allInnerTexts())).map((s) => Number(s.replace(/\D/g, '')))
    expect(revisions).toEqual([...new Set(revisions)].sort((a, b) => b - a))
    expect(revisions.length).toBe((await pagerRange(page, 'helm-history-pager')).total)
  })

  test('the YAML status line says read-only until Edit', async ({ page }) => {
    await page.goto('/configuration/configmaps?cluster=self')
    await search(page, 'kube-root-ca.crt')
    await page.getByRole('cell', { name: 'kube-root-ca.crt', exact: true }).first().click()
    const drawer = page.locator(DRAWER).last()
    await drawer.getByRole('button', { name: /^YAML$/ }).first().click()
    const status = drawer.locator('p').filter({ hasText: /^(Read-only|읽기 전용|Edit YAML|YAML 편집)$/ })
    await expect(status).toHaveText(/^(Read-only|읽기 전용)$/, { timeout: 15_000 })
    await drawer.getByRole('button', { name: /^(Edit|편집)$/ }).first().click()
    await expect(status).toHaveText(/^(Edit YAML|YAML 편집)$/)
    await drawer.getByRole('button', { name: /^(Cancel|취소)$/ }).first().click()
  })

  test('the Audit target column names the kind with a bare ID', async ({ page, request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    // a role made here, so the search below always has a row to find
    const made = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: `e2e-audit-target-${stamp()}`, description: 'e2e', permissions: ['menu.dashboard'] } })
    expect(made.status(), await made.text()).toBeLessThan(300)
    const { id } = (await made.json()) as { id: number }
    try {
      await page.goto('/admin/audit')
      await page.getByPlaceholder('k8s.pod.delete').fill('admin.roles.create')
      await page.getByRole('button', { name: /^(Search|조회)$/ }).first().click()
      // data rows only: the rows that fill the rest of the page sit in a body of their own, hidden from readers
      const cells = (i: number) => page.locator('main tbody:not([aria-hidden]) tr').evaluateAll((rows, n) => rows.map((r) => (r as HTMLTableRowElement).cells[n]?.innerText.trim() ?? ''), i)
      // the rows of the search, not the unfiltered list still on screen: there is a row, and every Action cell is the one searched for
      await expect.poll(async () => {
        const actions = await cells(3)
        return actions.length > 0 && actions.every((a) => a === 'admin.roles.create')
      }, { timeout: 15_000 }).toBe(true)
      const targets = await cells(4)
      expect(targets.filter((t) => /^\d+$/.test(t))).toEqual([])
      expect(targets).toContain(`role/${id}`)
    } finally {
      await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin) })
    }
  })
})
