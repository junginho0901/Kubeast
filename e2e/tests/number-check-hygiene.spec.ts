import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// Number check of Cluster hygiene on self: a check's "(N)" in the picker is the rows picking it lists (exempt
// findings too under "All severities"), the Checks tab gives a check's findings by their own severity as the cards
// count them (a certificate five days from expiry is critical in the warning check tls.expiry), and with more findings than the
// report lists (5000) the Findings tab counts all of them and the note says how many are listed. Past sign-offs page on
// the server: 105 written to the database for the run (e2e-hyg-hist-*, removed after) are each on a page, newest first.

const HYGIENE = { path: '/cluster/hygiene', cluster: 'self' }
const NS = 'e2e-hygiene-counts'
const MANY = 5100

const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-number-hygiene-')), 'kubeconfig')
fs.writeFileSync(kcPath, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
const kubectl = (args: string, input?: string) =>
  execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).trim()
const psql = (sql: string) =>
  execFileSync('kubectl', ['--kubeconfig', kcPath, '--context', `kind-${runKind('kubeast')}`, '-n', 'kubeast', 'exec', 'deploy/postgres', '--', 'psql', '-U', 'kubeast', '-d', 'kubeast', '-tAc', sql], { encoding: 'utf8' }).trim()

// a certificate that expires in five days: critical (the dev install's critical line is seven days)
function shortLivedCert(dir: string): { crt: string; key: string } {
  const crt = path.join(dir, 'tls.crt')
  const key = path.join(dir, 'tls.key')
  execSync(`openssl req -x509 -newkey rsa:2048 -nodes -days 5 -subj /CN=e2e-hygiene-counts.example.com -keyout ${key} -out ${crt}`, { stdio: 'ignore' })
  return { crt, key }
}

const tlsSecret = (name: string, crt: string, key: string, annotations?: Record<string, string>) => JSON.stringify({
  apiVersion: 'v1', kind: 'Secret', type: 'kubernetes.io/tls', metadata: { name, namespace: NS, ...(annotations ? { annotations } : {}) },
  data: { 'tls.crt': Buffer.from(crt).toString('base64'), 'tls.key': Buffer.from(key).toString('base64') },
})

type Finding = { check: string; severity: string; namespace?: string; name: string; exempt?: boolean }
type Report = {
  counts: { critical: number; warning: number; info: number; exempt: number }
  checks: { id: string; severity: string; findings: number; exempt: number; severities?: Record<string, number> }[]
  findings: Finding[]
  truncated?: boolean
}

const pagerTotal = (n: number) => new RegExp(`of ${n}(?!\\d)|(?<!\\d)${n}개 중`)

async function reportOf(page: Page): Promise<Report> {
  const res = await page.request.get(`/api/v1/cluster/hygiene?cluster=${HYGIENE.cluster}`)
  expect(res.ok(), `hygiene: ${res.status()}`).toBeTruthy()
  return (await res.json()).report
}

// Opens the screen and gives the report it read. A second read may differ: a namespace an earlier spec deletes without
// waiting takes its findings with it.
async function open(page: Page): Promise<Report> {
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/cluster/hygiene', { timeout: 60_000 })
  await page.goto(`${HYGIENE.path}?cluster=${HYGIENE.cluster}`)
  await page.getByTestId('hygiene-cluster').click()
  await page.getByTestId(`hygiene-cluster-opt-${HYGIENE.cluster}`).click()
  await expect(page.getByTestId('hygiene-summary')).toBeVisible({ timeout: 60_000 })
  const res = await read
  expect(res.ok(), `hygiene: ${res.status()}`).toBeTruthy()
  return (await res.json()).report
}

test.describe('Number check — Cluster hygiene', () => {
  test.beforeAll(() => {
    test.setTimeout(240_000)
    kubectl(`delete namespace/${NS} --ignore-not-found --timeout=180s`)
    kubectl(`create namespace ${NS}`)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-hygiene-counts-'))
    const { crt, key } = shortLivedCert(dir)
    const pem = fs.readFileSync(crt, 'utf8')
    const pkey = fs.readFileSync(key, 'utf8')
    for (const doc of [
      tlsSecret('soon-a', pem, pkey),
      tlsSecret('soon-b', pem, pkey),
      tlsSecret('unreadable', 'not a cert', 'unused'),
      tlsSecret('soon-exempt', pem, pkey, { 'kubeast.io/hygiene-exempt': 'tls.expiry', 'kubeast.io/hygiene-exempt-reason': 'e2e test CA' }),
    ]) kubectl('create -f -', doc)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test.afterAll(() => {
    kubectl(`delete namespace/${NS} --wait=false --ignore-not-found`)
  })

  test('a check counts what picking it lists, and its findings by their own severity', async ({ page }) => {
    test.setTimeout(180_000)
    const rep = await open(page)
    expect(rep.truncated ?? false, 'the report lists every finding').toBe(false)
    const mine = rep.findings.filter((f) => f.namespace === NS && f.check === 'tls.expiry')
    // what kubectl made: two expiring in five days (critical), one unreadable (warning), one exempt
    expect(mine.map((f) => `${f.name}:${f.exempt ? 'exempt' : f.severity}`).sort(), 'the fixture findings')
      .toEqual(['soon-a:critical', 'soon-b:critical', 'soon-exempt:exempt', 'unreadable:warning'])
    const tls = rep.findings.filter((f) => f.check === 'tls.expiry')
    const tlsBy = (s: string) => tls.filter((f) => !f.exempt && f.severity === s).length
    const all = rep.counts.critical + rep.counts.warning + rep.counts.info + rep.counts.exempt
    // the API: a check's severities add up to the cards
    for (const s of ['critical', 'warning', 'info'] as const) {
      expect.soft(rep.checks.reduce((n, c) => n + (c.severities?.[s] ?? 0), 0), `the checks' ${s} findings = the ${s} card`).toBe(rep.counts[s])
    }

    // Findings (N) = every finding
    await expect.soft(page.getByTestId('hygiene-tab-findings'), 'the Findings tab').toContainText(`(${all})`)
    // the picker's "(N)" for tls.expiry is the rows it lists under All severities, exempt ones too
    await page.getByTestId('hygiene-filter-check').click()
    const option = page.getByRole('option', { name: /^(TLS certificate expiry|TLS 인증서 만료) \(\d+\)$/ })
    await expect.soft(option, 'the picker count').toHaveText(new RegExp(`\\(${tls.length}\\)$`))
    await option.click()
    await expect.soft(page.getByTestId('hygiene-pager'), 'the rows it lists').toContainText(pagerTotal(tls.length))
    // the Checks tab: tls.expiry's findings by severity, as the list has them
    await page.getByTestId('hygiene-tab-checks').click()
    const cell = page.getByTestId('hygiene-check-row').filter({ hasText: 'tls.expiry' }).locator('td').nth(1)
    await expect.soft(cell, 'critical in tls.expiry').toContainText(new RegExp(`(Critical|치명) ${tlsBy('critical')}(?!\\d)`))
    await expect.soft(cell, 'warning in tls.expiry').toContainText(new RegExp(`(Warning|경고) ${tlsBy('warning')}(?!\\d)`))
  })

  test('an owner whose pods differ mid-rollout has a row per finding as each pod gives it, with its pods', async ({ page }) => {
    test.setTimeout(180_000)
    // two Deployments stuck mid-rollout: no scheduler takes their pods, so the new one never becomes available and
    // the two old pods stay — one changes the image, the other only adds its own exemption to the new pods
    const deployment = (name: string, image: string, annotations?: Record<string, string>) => JSON.stringify({
      apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace: NS },
      spec: {
        replicas: 2, selector: { matchLabels: { app: name } },
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
        template: {
          metadata: { labels: { app: name }, ...(annotations ? { annotations } : {}) },
          spec: { schedulerName: 'e2e-none', containers: [{ name: 'app', image }] },
        },
      },
    })
    const exempt = { 'kubeast.io/hygiene-exempt': 'image.latest', 'kubeast.io/hygiene-exempt-reason': 'e2e new template' }
    kubectl('apply -f -', deployment('rollout-image', 'e2e.local/web:latest'))
    kubectl('apply -f -', deployment('rollout-exempt', 'e2e.local/api:latest'))
    const pods = (name: string) => kubectl(`get pods -n ${NS} -l app=${name} -o jsonpath='{range .items[*]}{.spec.containers[0].image}{" "}{.metadata.annotations.kubeast\\.io/hygiene-exempt}{"\\n"}{end}'`).split('\n').filter(Boolean)
    await expect.poll(() => [pods('rollout-image').length, pods('rollout-exempt').length], { timeout: 60_000 }).toEqual([2, 2])
    kubectl('apply -f -', deployment('rollout-image', 'e2e.local/web'))
    kubectl('apply -f -', deployment('rollout-exempt', 'e2e.local/api:latest', exempt))
    await expect.poll(() => [pods('rollout-image').length, pods('rollout-exempt').length], { timeout: 60_000 }).toEqual([3, 3])
    // what kubectl lists: the pods by image, and by whether their own annotation exempts image.latest
    const count = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {})
    const wantImage = count(pods('rollout-image').map((l) => `image ${l.split(' ')[0]}`))
    const wantExempt = count(pods('rollout-exempt').map((l) => (l.split(' ')[1] ? 'exempt' : 'not exempt')))
    expect(wantImage, 'kubectl: two old pods and one new').toEqual({ 'image e2e.local/web:latest': 2, 'image e2e.local/web': 1 })
    expect(wantExempt, 'kubectl: one exempt new pod').toEqual({ exempt: 1, 'not exempt': 2 })

    const rows = (rep: Report, name: string) => (rep.findings as (Finding & { kind: string; message: string; pods?: number })[])
      .filter((f) => f.namespace === NS && f.kind === 'Deployment' && f.name === name && f.check === 'image.latest')
    const rep = await reportOf(page)
    const byImage: Record<string, number> = {}
    for (const f of rows(rep, 'rollout-image')) byImage[f.message] = (byImage[f.message] ?? 0) + (f.pods ?? 1)
    const byExempt: Record<string, number> = {}
    for (const f of rows(rep, 'rollout-exempt')) byExempt[f.exempt ? 'exempt' : 'not exempt'] = (byExempt[f.exempt ? 'exempt' : 'not exempt'] ?? 0) + (f.pods ?? 1)
    expect.soft(byImage, 'a row per image, with its pods').toEqual(wantImage)
    expect.soft(byExempt, 'a row per own exemption, with its pods').toEqual(wantExempt)

    // the screen: the rows of rollout-image, each message with its pods ("N Pods" above one)
    await open(page)
    await page.getByPlaceholder(/Search Namespace, name, message|Namespace, 이름, 내용 검색/).fill('rollout-image')
    // every page of the rows that fit the screen
    const pager = page.getByTestId('hygiene-pager')
    await expect(pager).toContainText(/Showing 1-\d+ of \d+|(?<!\d)\d+개 중 1-\d+/, { timeout: 30_000 })
    const rangeText = async () => /Showing \d+-\d+ of \d+|\d+개 중 \d+-\d+/.exec(await pager.innerText())?.[0] ?? ''
    const onScreen: Record<string, number> = {}
    const next = pager.getByRole('button', { name: /^(Next|다음)$/ })
    for (let p = 0; p < 50; p++) {
      for (const row of await page.getByTestId('hygiene-finding-row').filter({ hasText: /image e2e\.local\/web/ }).all()) {
        const cells = row.locator('td')
        const object = await cells.nth(3).innerText()
        const message = (await cells.nth(4).innerText()).split('\n')[0].trim()
        const n = object.match(/(\d+) Pods|Pod (\d+)개/)
        onScreen[message] = (onScreen[message] ?? 0) + Number(n?.[1] ?? n?.[2] ?? 1)
      }
      if (await next.isDisabled()) break
      const before = await rangeText()
      await next.click()
      await expect.poll(rangeText, { message: `page ${p + 2}` }).not.toBe(before)
    }
    expect.soft(onScreen, 'the screen rows').toEqual(wantImage)
  })

  test('past sign-offs page on the server: every sign-off the cluster keeps, past the hundred one answer holds, newest first', async ({ page }) => {
    test.setTimeout(180_000)
    const run = Date.now().toString(36)
    const prefix = withUndo('e2e-hyg-hist-', (p) => psql(`DELETE FROM hygiene_reviews WHERE id LIKE '${p}%'`))
    const note = (i: number) => `e2e history ${run} ${String(i).padStart(3, '0')}`
    psql(`DELETE FROM hygiene_reviews WHERE id LIKE '${prefix}%'`)
    try {
      // 105 sign-offs a minute apart, as the server writes them (UTC, no snapshot needed for the list)
      psql(`INSERT INTO hygiene_reviews (id, cluster, reviewed_by_email, reviewed_at, note)
            SELECT format('${prefix}${run}-%s', lpad(i::text, 3, '0')), '${HYGIENE.cluster}', 'e2e-hist@kubeast.local',
                   date_trunc('second', now() at time zone 'utc') - make_interval(mins => i + 1), format('e2e history ${run} %s', lpad(i::text, 3, '0'))
              FROM generate_series(0, 104) AS i`)
      const total = Number(psql(`SELECT count(*) FROM hygiene_reviews WHERE cluster = '${HYGIENE.cluster}'`))
      expect(total, 'the cluster keeps the 105 of the run').toBeGreaterThanOrEqual(105)

      await open(page)
      await page.getByTestId('hygiene-tab-history').click()
      const pager = page.getByTestId('hygiene-history-pager')
      await expect(pager, 'every sign-off counted').toContainText(pagerTotal(total), { timeout: 30_000 })
      expect.soft(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 'the page scrolls by').toBeLessThanOrEqual(1)
      const rangeText = async () => /Showing \d+-\d+ of \d+|\d+개 중 \d+-\d+/.exec(await pager.innerText())?.[0] ?? ''
      const next = pager.getByRole('button', { name: /^(Next|다음)$/ })
      const notes: string[] = []
      for (let p = 0; p < 200; p++) {
        notes.push(...(await page.getByTestId('hygiene-history-row').evaluateAll((trs) => trs.map((tr) => (tr as HTMLTableRowElement).cells[2].innerText.trim()))))
        if (await next.isDisabled()) break
        const before = await rangeText()
        await next.click()
        await expect.poll(rangeText, { message: `page ${p + 2}` }).not.toBe(before)
      }
      expect.soft(notes.length, 'every sign-off on one page or another').toBe(total)
      expect.soft(notes.filter((n) => n.startsWith(`e2e history ${run} `)), 'the run\'s sign-offs, newest first, each once').toEqual(Array.from({ length: 105 }, (_, i) => note(i)))
    } finally {
      psql(`DELETE FROM hygiene_reviews WHERE id LIKE '${prefix}%'`)
    }
  })

  test('with more findings than the report lists, the tab counts all of them and the note says how many are listed', async ({ page }) => {
    test.setTimeout(420_000)
    // 5100 unreadable certificates, a warning finding each
    const docs = Array.from({ length: MANY }, (_, i) => tlsSecret(`many-${i}`, 'not a cert', 'unused'))
    for (let i = 0; i < docs.length; i += 500) {
      kubectl('create -f -', JSON.stringify({ apiVersion: 'v1', kind: 'List', items: docs.slice(i, i + 500).map((d) => JSON.parse(d)) }))
    }
    expect(Number(kubectl(`get secrets -n ${NS} --field-selector type=kubernetes.io/tls --no-headers -o name | wc -l`)), 'the Secrets kubectl lists').toBe(MANY + 4)
    const rep = await open(page)
    const all = rep.counts.critical + rep.counts.warning + rep.counts.info + rep.counts.exempt
    expect({ truncated: rep.truncated, listed: rep.findings.length }, 'the report lists 5000').toEqual({ truncated: true, listed: 5000 })
    expect(rep.findings.filter((f) => f.namespace === NS).length, 'most of them listed').toBeGreaterThan(0)
    expect(all, 'all of them counted').toBeGreaterThanOrEqual(MANY + 4)

    await expect.soft(page.getByTestId('hygiene-tab-findings'), 'the Findings tab').toContainText(`(${all})`)
    await expect.soft(page.getByText(/findings are (shown|listed)|건만 (표시|목록)/), 'the note').toContainText(new RegExp(`5000 most severe of the ${all} findings|발견 ${all}건 중 심각한 순으로 5000건`))
    await expect.soft(page.getByTestId('hygiene-pager'), 'the rows listed').toContainText(pagerTotal(5000))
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
