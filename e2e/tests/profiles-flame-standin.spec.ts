import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { runKind } from './kind-names'

// The Profiles screen's flame chart and time range over a stand-in Parca the spec puts in the cluster
// (parca-standin.py, run with the install's own ai-service image) and registers as a profile store of `self`. It skips
// unless the profile store feature is on and the install may reach the stand-in: features.profileStore.enabled,
// parca.kubeast-e2e-parca.svc in features.clusterStoreAllowedHosts (when that list is not empty) and the Pod network at
// port 7070 in features.profileStore.egressCIDRs.

const NS = 'kubeast-e2e-parca'
const STORE = `e2e-parca-${Date.now().toString(36)}`
const CLUSTER = 'self'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-parca-'))
const kubeconfig = path.join(dir, 'kubeconfig')
const exec = (bin: string, args: string[], input?: string) => execFileSync(bin, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 180_000 })
const kubectl = (args: string[], input?: string) => exec('kubectl', ['--kubeconfig', kubeconfig, ...args], input)

// what the install's own values lack for this spec, or '' (a read that fails here is a failure, not a skip)
function lacks(): string {
  const values = JSON.parse(exec('helm', ['--kubeconfig', kubeconfig, '-n', process.env.E2E_HELM_NAMESPACE || 'kubeast', 'get', 'values', process.env.E2E_HELM_RELEASE || 'kubeast', '-a', '-o', 'json']))
  const store = values.features?.profileStore
  if (!store?.enabled) return 'features.profileStore is off'
  if (!(store.egressCIDRs ?? []).some((e: { port?: number }) => Number(e.port) === 7070)) return 'no egress to port 7070 in features.profileStore.egressCIDRs'
  return ''
}

test.describe('profiles over a stand-in Parca', () => {
  let admin = ''
  let skip = ''

  test.beforeAll(async ({ request }) => {
    test.setTimeout(240_000)
    try {
      fs.writeFileSync(kubeconfig, exec('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')]), { mode: 0o600 })
    } catch {
      skip = 'no kubeconfig of the run\'s kind cluster'
      return
    }
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards')) { skip = 'the dashboards module is off'; return }
    skip = lacks()
    if (skip) return
    const image = kubectl(['-n', process.env.E2E_HELM_NAMESPACE || 'kubeast', 'get', 'deployment', 'ai-service', '-o', 'jsonpath={.spec.template.spec.containers[0].image}'])
    kubectl(['apply', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: NS } }))
    kubectl(['-n', NS, 'apply', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'parca' }, data: { 'standin.py': fs.readFileSync(path.join(__dirname, 'parca-standin.py'), 'utf8') } }))
    kubectl(['-n', NS, 'apply', '-f', '-'], JSON.stringify({
      apiVersion: 'v1', kind: 'List', items: [
        { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'parca', labels: { app: 'parca' } }, spec: {
          automountServiceAccountToken: false,
          containers: [{ name: 'parca', image, imagePullPolicy: 'IfNotPresent', command: ['python3', '-u', '/standin/standin.py'], ports: [{ containerPort: 7070 }], readinessProbe: { tcpSocket: { port: 7070 } }, volumeMounts: [{ name: 'standin', mountPath: '/standin' }] }],
          volumes: [{ name: 'standin', configMap: { name: 'parca' } }],
        } },
        { apiVersion: 'v1', kind: 'Service', metadata: { name: 'parca' }, spec: { selector: { app: 'parca' }, ports: [{ port: 7070 }] } },
      ],
    }))
    kubectl(['-n', NS, 'wait', '--for=condition=Ready', 'pod/parca', '--timeout=120s'])
    const res = await request.post(`/api/v1/clusters/${CLUSTER}/stores`, { headers: bearer(admin), failOnStatusCode: false, data: { signal: 'profiles', name: STORE, kind: 'parca', url: `http://parca.${NS}.svc:7070`, cluster_value: 'kubeast' } })
    if (res.status() === 400 && (await res.text()).includes('clusterStoreAllowedHosts')) { skip = `parca.${NS}.svc is not in features.clusterStoreAllowedHosts`; return }
    expect(res.status(), await res.text()).toBe(201)
    // the registry is read by k8s-service a moment later
    const answers = async () => (await (await request.get(`/api/v1/obs/profiles/status?cluster=${CLUSTER}&source=${STORE}`, { headers: bearer(admin), failOnStatusCode: false })).json()).available === true
    await expect.poll(() => answers().catch(() => false), { timeout: 60_000, intervals: [2_000], message: 'the console does not reach the stand-in' }).toBe(true)
  })

  test.afterAll(async ({ request }) => {
    test.setTimeout(180_000)
    if (!fs.existsSync(kubeconfig)) return
    const removed = admin ? await request.delete(`/api/v1/clusters/${CLUSTER}/stores/profiles/${STORE}`, { headers: bearer(admin), failOnStatusCode: false }) : null
    kubectl(['delete', 'namespace', NS, '--ignore-not-found', '--wait=true', '--timeout=120s'])
    if (removed) expect([204, 404], 'the stand-in store is removed').toContain(removed.status())
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  // what the stand-in was asked for a flame chart, oldest first
  const chartAsks = () => kubectl(['-n', NS, 'logs', 'pod/parca']).split('\n').filter((l) => l.includes('REPORT_TYPE_FLAMECHART')).map((l) => JSON.parse(l).query as Record<string, string[]>)
  const minutes = (q: Record<string, string[]>) => Math.round((Date.parse(q['merge.end'][0]) - Date.parse(q['merge.start'][0])) / 60_000)

  const open = async (page: Page) => {
    await page.goto(`/profiles?cluster=${CLUSTER}&psrc=${STORE}&from=now-10m&to=now`)
    await expect(page.getByTestId('profiles-chart-section')).toBeVisible({ timeout: 30_000 })
  }
  const pickRange = async (page: Page, from: string) => {
    await page.getByTestId('dashboard-time-range').click()
    await page.getByTestId('dashboard-time-from').fill(from)
    await page.getByTestId('dashboard-time-to').fill('now')
    await page.getByTestId('dashboard-time-apply').click()
  }

  test('the flame chart needs a pod, draws its lanes and says the picked bar, over the range chosen', async ({ page }) => {
    await open(page)
    const read = page.getByTestId('profiles-chart-run')
    await expect(page.getByTestId('profiles-chart-blocked')).toBeVisible()
    await expect(read).toBeDisabled()
    await page.getByTestId('profiles-pod').fill('standin-0')
    await expect(page.getByTestId('profiles-chart-blocked')).toHaveCount(0)
    await read.click()

    const chart = page.getByTestId('profiles-chart')
    await expect(chart).toBeVisible({ timeout: 30_000 })
    const lanes = chart.getByTestId('profiles-chart-lane')
    await expect(lanes).toHaveCount(2)
    // the busier thread first
    await expect(lanes.nth(0)).toContainText('thread_id=11')
    await expect(lanes.nth(1)).toContainText('thread_id=22')
    await expect(chart.getByTestId('profiles-chart-of')).toContainText('standin-0')
    const bars = lanes.nth(0).getByRole('img')
    await expect(bars).toHaveCount(3)
    expect(chartAsks().map(minutes)).toEqual([10])
    expect(chartAsks()[0]['merge.query'][0]).toContain('pod="standin-0"')

    await bars.first().focus()
    await expect(page.getByTestId('profiles-chart-picked')).toContainText('standin.main')
    const first = await page.getByTestId('profiles-chart-picked').innerText()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('profiles-chart-picked')).not.toHaveText(first)
    await expect(page.getByTestId('profiles-chart-picked')).toContainText('standin.main')
    await lanes.nth(1).getByRole('img').focus()
    await expect(page.getByTestId('profiles-chart-picked')).toContainText('standin.idle')

    // another range: the chart on screen says it is of the earlier one until it is read again, which asks the new range
    await pickRange(page, 'now-5m')
    await expect(page.getByTestId('profiles-chart-stale')).toBeVisible()
    expect(chartAsks()).toHaveLength(1)
    await read.click()
    await expect(page.getByTestId('profiles-chart-stale')).toHaveCount(0)
    await expect.poll(() => chartAsks().map(minutes)).toEqual([10, 5])

    // past 15 minutes there is no flame chart to read
    await pickRange(page, 'now-1h')
    await expect(page.getByTestId('profiles-chart-blocked')).toBeVisible()
    await expect(read).toBeDisabled()
    expect(chartAsks()).toHaveLength(2)
  })

  test('a run reads the profile again over a range picked after it', async ({ page }) => {
    await open(page)
    const asked: number[] = []
    page.on('request', (r) => {
      const u = new URL(r.url())
      if (u.pathname === '/api/v1/obs/profiles/render') asked.push(Math.round((Date.parse(u.searchParams.get('end') as string) - Date.parse(u.searchParams.get('start') as string)) / 60_000))
    })
    await page.getByTestId('profiles-run').click()
    await expect(page.getByRole('table').first()).toContainText('standin.main', { timeout: 30_000 })
    await pickRange(page, 'now-30m')
    await expect.poll(() => asked).toEqual([10, 30])
    await expect(page.getByRole('table').first()).toContainText('standin.main')
  })
})
