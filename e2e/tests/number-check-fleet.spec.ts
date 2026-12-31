import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { test, expect, type Page, type Response } from '@playwright/test'
import { pageScroll, pagerRange, readEveryPage } from './list-pages'

// Number check of the Fleet screen. Overview: each number on it is what the API answered this page — the footer's
// total is the clusters of the list, a line's version, nodes and pods are its cluster's counts, CPU and Memory its
// metrics store's value, and Firing alerts the inbox's count of that cluster. A read that did not answer shows no number.
// Resources, with the cluster the console runs on chosen alone: the count in its cell, the footer's total and each line's
// namespace, name, ready and restarts, in the answer's order, are the pod page the tab got.

const FLEET = { path: '/fleet' }
const EN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))

type Counts = { cluster_version?: string; node_count: number | null; pod_count: number | null; estimated?: string[]; partial?: string[] }
type Pods = { total: number; items: Array<{ namespace: string; name: string; ready?: string; restart_count?: number }> }
type Metric = { available: boolean; results: Array<{ value: number | null }> }
type Line = { id: string; version: string; nodes: string; pods: string; cpu: string; memory: string; alerts: string | null }

// the answers the page itself got, the newest for each read
function record(page: Page) {
  const got = {
    clusters: null as string[] | null,
    counts: new Map<string, Counts | null>(),
    cpu: new Map<string, Metric | null>(),
    memory: new Map<string, Metric | null>(),
    alerts: null as Record<string, number> | null,
  }
  page.on('response', async (res: Response) => {
    const url = new URL(res.url())
    const cluster = url.searchParams.get('cluster') ?? ''
    const body = async () => (res.ok() ? await res.json().catch(() => null) : null)
    if (url.pathname === '/api/v1/clusters' && url.searchParams.get('accessibleOnly') === 'true') {
      const list = await body()
      if (list) got.clusters = (list.items as { id: string }[]).map((c) => c.id)
    } else if (url.pathname === '/api/v1/cluster/cluster-counts') {
      got.counts.set(cluster, await body())
    } else if (url.pathname === '/api/v1/cluster/prometheus/query') {
      const kind = (url.searchParams.get('query') ?? '').includes('memory') ? got.memory : got.cpu
      kind.set(cluster, await body())
    } else if (url.pathname === '/api/v1/alerts/inbox' && url.searchParams.has('clusters')) {
      got.alerts = (await body())?.counts_by_cluster ?? null
    }
  })
  return got
}

// the lines of the page shown, once none of its cells is still loading
async function lines(page: Page): Promise<Line[]> {
  const table = page.getByTestId('fleet-table')
  await expect(table).not.toContainText(EN.fleet.loading, { timeout: 60_000 })
  return table.locator('tr[data-testid^="fleet-row-"]').evaluateAll((rows) => rows.map((r) => {
    const cell = (id: string) => r.querySelector(`[data-testid="fleet-${id}"]`)?.textContent?.trim() ?? null
    return {
      id: (r.getAttribute('data-testid') ?? '').slice('fleet-row-'.length),
      version: cell('version')!, nodes: cell('nodes')!, pods: cell('pods')!, cpu: cell('cpu')!, memory: cell('memory')!, alerts: cell('alerts'),
    }
  }))
}

test.describe('number check: Fleet', () => {
  test('every number on the screen is the API\'s', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const got = record(page)
    await page.goto(`${FLEET.path}?cluster=self`)
    await expect.poll(() => got.clusters?.length ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
    const ids = got.clusters!
    await expect.poll(async () => (await pagerRange(page, 'fleet-pager', { uncounted: 'nan' })).total, { timeout: 30_000 }).toBe(ids.length)

    const all = await readEveryPage(page, 'fleet-pager', () => lines(page))
    expect(all.map((l) => l.id), 'every cluster of the list once, in its order').toEqual(ids)
    expect(await pageScroll(page)).toBeLessThanOrEqual(1)

    for (const line of all) {
      const counts = got.counts.get(line.id)
      expect(line.version, `${line.id} version`).toBe(counts?.cluster_version || '-')
      for (const [kind, key] of [['nodes', 'node_count'], ['pods', 'pod_count']] as const) {
        const n = counts?.[key]
        if (typeof n === 'number') expect(line[kind], `${line.id} ${kind}`).toBe(`${counts!.partial?.includes(kind) ? '≥' : ''}${counts!.estimated?.includes(kind) ? '≈' : ''}${n.toLocaleString('en-US')}`)
        else expect(line[kind], `${line.id} ${kind}: no count was answered`).not.toMatch(/\d/)
      }
      for (const kind of ['cpu', 'memory'] as const) {
        const answer = got[kind].get(line.id)
        const value = answer?.available ? answer.results[0]?.value : null
        if (typeof value === 'number') expect(line[kind], `${line.id} ${kind}`).toBe(`${value.toFixed(1)}%`)
        else expect(line[kind], `${line.id} ${kind}: no value was answered`).not.toMatch(/\d/)
      }
      // the column is there only with the alerts inbox on
      if (line.alerts === null) continue
      const firing = got.alerts?.[line.id]
      if (typeof firing === 'number') expect(line.alerts, `${line.id} firing alerts`).toBe(firing.toLocaleString('en-US'))
      else expect(line.alerts, `${line.id} firing alerts: no count was answered`).not.toMatch(/\d/)
    }
    // the cluster the console runs on answers: the comparison above was not only of empty cells
    const self = all.find((l) => l.id === 'self')!
    expect(self.nodes).toMatch(/^≈?[1-9][\d,]*$/)
    expect(self.pods).toMatch(/^≈?[1-9][\d,]*$/)
  })

  test('the Resources tab of one cluster: its cell, lines and total are the API\'s', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const names = new Map<string, string>()
    const pages = new Map<string, Pods>()
    page.on('response', async (res: Response) => {
      const url = new URL(res.url())
      if (!res.ok()) return
      if (url.pathname === '/api/v1/clusters' && url.searchParams.get('accessibleOnly') === 'true') {
        const list = await res.json().catch(() => null)
        for (const c of (list?.items ?? []) as { id: string; display_name?: string }[]) names.set(c.id, c.display_name || c.id)
      } else if (url.pathname === '/api/v1/cluster/pods/page' && url.searchParams.get('passive') === '1') {
        const answer = await res.json().catch(() => null)
        if (answer?.passive) pages.set(url.searchParams.get('cluster') ?? '', answer)
      }
    })
    await page.goto(`${FLEET.path}?cluster=self&tab=resources&clusters=self`)
    await expect.poll(() => pages.has('self'), { timeout: 60_000, message: 'the server must answer the passive=1 pod read of the cluster' }).toBe(true)
    const self = pages.get('self')!
    expect(self.items.length, 'the cluster the console runs on has pods').toBeGreaterThan(0)
    await expect.poll(async () => (await pagerRange(page, 'list-pager', { uncounted: 'nan' })).total, { timeout: 30_000 }).toBe(self.items.length)
    const count = (n: number) => n.toLocaleString('en-US')
    const said = self.total > self.items.length
      ? EN.fleet.resources.some.replace('{{shown}}', count(self.items.length)).replace('{{total}}', count(self.total))
      : count(self.total)
    await expect(page.getByTestId('fleet-count-self')).toHaveText(said)

    const shown = await readEveryPage(page, 'list-pager', () => page.getByTestId('fleet-pod-row').evaluateAll((rows) => rows.map((r) => {
      const cells = Array.from(r.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? '')
      // cluster, namespace, name, ready, restarts
      return [cells[0], cells[1], cells[2], cells[3], cells[5]].join('|')
    })))
    const answered = self.items.map((p) => [names.get('self') ?? 'self', p.namespace, p.name, p.ready || '-', String(p.restart_count ?? 0)].join('|'))
    expect(shown).toEqual(answered)
  })

  test('the Deployments of one cluster: the total and each state\'s count are kubectl\'s', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    // the dev install's cluster is the one kubectl's current context names
    type Dep = { spec: { replicas?: number }; status: { availableReplicas?: number; conditions?: Array<{ type: string; status: string }> } }
    const deployments = () => JSON.parse(execFileSync('kubectl', ['get', 'deployments', '-A', '-o', 'json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).items as Dep[]
    // the card a Deployment counts on (frontend pages/workloads/stateCards.ts)
    const state = (d: Dep) => {
      const has = (type: string, status: string) => !!d.status.conditions?.some((c) => c.type === type && c.status === status)
      if ((d.spec.replicas ?? 0) > 0 && !d.status.availableReplicas) return 'unavailable'
      if (has('Progressing', 'False')) return 'unavailable'
      return has('Available', 'True') ? 'healthy' : 'degraded'
    }
    const count = (n: number) => n.toLocaleString('en-US')
    // the cluster moves (a namespace another spec deleted is still going): each state reads both again until they say the same
    for (const wanted of ['', 'healthy', 'degraded', 'unavailable']) {
      await expect(async () => {
        const listed = deployments()
        await page.goto(`${FLEET.path}?cluster=self&tab=resources&clusters=self&kind=deployments${wanted ? `&state=${wanted}` : ''}`)
        const total = listed.filter((d) => !wanted || state(d) === wanted).length
        const said = total > 500 ? EN.fleet.resources.some.replace('{{shown}}', '500').replace('{{total}}', count(total)) : count(total)
        await expect(page.getByTestId('fleet-count-self'), wanted || 'all').toHaveText(said, { timeout: 5_000 })
      }).toPass({ timeout: 20_000 })
    }
  })
})
