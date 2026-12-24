import fs from 'node:fs'
import path from 'node:path'

import { test, expect } from '@playwright/test'

import { frameOf, kindOf, watchIsOn } from './live-frames'
import { kindUp, needsKind } from './kind-up'

// A list's Refresh that fails says so under the header — when and the server's reason — until a Refresh that
// works takes the line away, or the page moves to another namespace or cluster. The screens are a sample of
// the 55 that read through hooks/useRefresh, one per way they read (a direct API read, invalidateQueries with
// throwOnError, a query's refetch, a hook a page draws), plus the Dashboard's own Refresh. After the page has
// loaded, every cluster read is answered 503 in the browser; the server is not asked.

const EN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))
const REASON = 'e2e stand-in: the cluster did not answer'
const SCREENS = [
  '/workloads/deployments?cluster=self',
  '/cluster/namespaces?cluster=self',
  '/configuration/configmaps?cluster=self',
  '/network/services?cluster=self',
  '/cluster/nodes?cluster=self',
  '/gpu/pods?cluster=self',
  '/gpu/nodes?cluster=self',
  '/gateway/backendtlspolicies?cluster=test2',
  '/?cluster=self',
]

test.describe("a list's Refresh that fails says so", () => {
  for (const screen of SCREENS) {
    test(screen, async ({ page }) => {
      test.skip(screen.includes('cluster=test2') && !kindUp('test2'), needsKind('test2'))
      await page.goto(screen)
      const head = page.locator('.page-head').first()
      const refresh = head.getByRole('button', { name: /^(Refresh|새로고침)$/ }).first()
      test.skip(!(await refresh.waitFor({ timeout: 20_000 }).then(() => true, () => false)), `${screen} shows no Refresh`)
      await page.waitForLoadState('networkidle')
      const reads = (u: URL) => u.pathname.startsWith('/api/v1/cluster/') || u.pathname.startsWith('/api/v1/gpu') || u.pathname.startsWith('/api/v1/prometheus')
      const fail = async (route: import('@playwright/test').Route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        await route.fulfill({ status: 503, json: { detail: REASON } })
      }
      await page.route(reads, fail)
      await refresh.click()
      const line = page.getByTestId('refresh-failed')
      await expect(line).toHaveText(new RegExp(`^${EN.common.refreshFailed.split('{{time}}')[0]}\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}: ${REASON}$`), { timeout: 30_000 })
      await page.waitForTimeout(4_000)
      await expect(line, 'it stays until a read works').toContainText(REASON)
      await page.unroute(reads, fail)
      await refresh.click()
      await expect(line, 'a Refresh that works takes it away').toHaveCount(0, { timeout: 30_000 })
    })
  }
})

// One press of a list's Refresh is one read of the list, past the server's cache (force_refresh=true): the page's own
// query reads nothing after it, where each press read the list a second time right after. The list's path, by screen,
// and the kind of its live list (Helm releases follows a stream of its own).
const ONE_READ: Array<[string, RegExp, string?]> = [
  ['/configuration/configmaps?cluster=self&namespace=kube-system', /^\/api\/v1\/cluster\/namespaces\/kube-system\/configmaps$/, 'configmaps'],
  ['/workloads/deployments?cluster=self&namespace=kube-system', /^\/api\/v1\/cluster\/namespaces\/kube-system\/deployments$/, 'deployments'],
  ['/network/services?cluster=self&namespace=kube-system', /^\/api\/v1\/cluster\/namespaces\/kube-system\/services$/, 'services'],
  ['/cluster/nodes?cluster=self', /^\/api\/v1\/cluster\/nodes$/, 'nodes'],
  ['/helm/releases?cluster=self', /^\/api\/v1\/helm\/releases$/],
]
// A RESYNC asks for a read within 5 s (useKubeWatchList RESYNC_READ_WITHIN_MS): the list is settled once that read has
// gone and nothing has come for this long.
const SETTLED_MS = 6_000

test.describe("a list's Refresh reads the list once", () => {
  for (const [screen, list, kind] of ONE_READ) {
    test(screen, async ({ page }) => {
      // The reads of the list before the presses: the first, by GET or by its first rows over the socket
      // (features.sharedWatch.firstRows), and the one a RESYNC without rows asks for, which a list that joins the
      // server's shared watch gets as it joins (from 0 to 5 s after it): those come before the presses are counted, as
      // does the list's watch (its first frame).
      let readAt = 0
      let resyncAt = 0
      const isOn = kind ? watchIsOn(kind) : undefined
      let watched = !kind
      page.on('request', (request) => {
        if (request.method() === 'GET' && list.test(new URL(request.url()).pathname)) readAt = Date.now()
      })
      page.on('websocket', (ws) => {
        if (!/wsMultiplexer/.test(ws.url())) return
        ws.on('framereceived', (f) => {
          if (isOn?.(f)) watched = true
          const frame = frameOf(f.payload)
          if (kind && frame?.type === 'RESYNC' && (frame.data as { rows?: boolean } | undefined)?.rows !== true && kindOf(frame.path) === kind) resyncAt = Date.now()
        })
      })
      await page.goto(screen)
      const refresh = page.locator('.page-head').first().getByRole('button', { name: /^(Refresh|새로고침)$/ }).first()
      // each of these screens has a Refresh: one not found is a failure, not a skip
      await expect(refresh, `${screen} shows its Refresh`).toBeVisible({ timeout: 20_000 })
      // the list drawn: its rows, or what it shows with none (Helm releases follows a stream that stays open, so the
      // page never goes network-idle)
      const drawn = page.locator('table tbody:not([aria-hidden="true"]) tr:not(.skeleton-row)').filter({ hasNotText: EN.common.loading })
        .or(page.getByText(EN.helmReleases.empty.title, { exact: true }))
      await expect(drawn.first(), 'the list is drawn').toBeVisible({ timeout: 20_000 })
      const drawnAt = Date.now()
      await expect.poll(() => watched && resyncAt <= readAt && Date.now() - Math.max(drawnAt, readAt, resyncAt) >= SETTLED_MS, {
        timeout: 30_000, intervals: [250], message: 'the list\'s watch is on, the list read what a RESYNC of it asked for, and nothing came after',
      }).toBe(true)
      const reads: string[] = []
      page.on('request', (request) => {
        const url = new URL(request.url())
        if (request.method() === 'GET' && list.test(url.pathname)) reads.push(url.searchParams.get('force_refresh') ?? '')
      })
      for (let press = 0; press < 3; press++) {
        await refresh.click()
        await expect(refresh, 'the read has ended').toBeEnabled({ timeout: 30_000 })
        await page.waitForTimeout(2_000)
      }
      expect(reads, 'one read past the cache a press, and no other read of the list').toEqual(['true', 'true', 'true'])
    })
  }
})
