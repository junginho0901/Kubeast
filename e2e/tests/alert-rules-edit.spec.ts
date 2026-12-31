import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { runKind } from './kind-names'
import { skipUnlessKit } from './kit-flag'

// Alerts > Rules with chart alerting.mode b: a rule object is made, edited over the version read and deleted from the
// screen. Skipped on an install in another mode, without the dashboards module or without the PrometheusRule CRD.

const name = `kubeast-e2e-rule-${Date.now()}`
const heldName = `${name}-held`

// A Prometheus object nothing selects for: with the operator's CRDs alone no pod comes of it, and replicas 0 keeps it so.
const DEAF = `apiVersion: monitoring.coreos.com/v1
kind: Prometheus
metadata:
  name: kubeast-e2e-deaf
  namespace: default
spec:
  replicas: 0
  ruleSelector:
    matchLabels:
      kubeast-e2e: never
  ruleNamespaceSelector: {}
`

function kubectl(): ((args: string[], input?: string) => string) | null {
  try {
    const kc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-alert-rules-')), 'kubeconfig')
    fs.writeFileSync(kc, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')], { encoding: 'utf8' }), { mode: 0o600 })
    return (args, input) => execFileSync('kubectl', ['--kubeconfig', kc, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 })
  } catch {
    return null
  }
}

test.describe('the rule objects of a cluster', () => {
  let admin = ''
  let skip = ''
  let cluster = ''
  let before: Record<string, unknown> = {}

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    if (features?.alerting?.mode !== 'b') { skip = 'alerting.mode is not b'; return }
    if (!features.modules?.enabled?.includes('dashboards')) { skip = 'the dashboards module is off'; return }
    const list = await (await request.get('/api/v1/clusters?accessibleOnly=true', { headers: bearer(admin) })).json()
    cluster = list.items[0].id
    const rules = await (await request.get(`/api/v1/alerting/rules?cluster=${cluster}`, { headers: bearer(admin) })).json()
    if (rules.warnings?.includes('no_prometheusrule_crd')) { skip = 'no PrometheusRule CRD'; return }
    before = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, write_target: 'direct' } })
  })

  test.beforeEach(() => {
    skipUnlessKit('E2E_ALERTING_B', skip)
  })

  test.afterAll(async ({ request }) => {
    if (skip || !cluster) return
    for (const made of [name, heldName]) {
      const left = await request.get(`/api/v1/alerting/rules/default/${made}?cluster=${cluster}`, { headers: bearer(admin) })
      if (!left.ok()) continue
      const { input } = await left.json()
      await request.delete(`/api/v1/alerting/rules/default/${made}?cluster=${cluster}&resourceVersion=${input.resourceVersion}`, { headers: bearer(admin) })
    }
    const now = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, version: now.version } })
  })

  test('are made, edited and deleted', async ({ page }) => {
    await page.goto(`/alerts?cluster=${cluster}`)
    await page.getByTestId('alert-tab-rules').click()
    await page.getByTestId('alerting-rules-new').click()
    await page.getByTestId('rule-edit-namespace').fill('default')
    await page.getByTestId('rule-edit-name').fill(name)
    await page.getByTestId('rule-edit-alert-0').fill('KubeastE2E')
    await page.getByTestId('rule-edit-expr-0').fill('vector(1) > 2')
    await page.getByTestId('rule-edit-check').click()
    await expect(page.getByTestId('rule-check-yaml')).toContainText('kind: PrometheusRule')
    // a save Prometheus would not read is held until asked again
    const save = async () => {
      await page.getByTestId('rule-edit-save').click()
      const held = page.getByTestId('rule-edit-held')
      await expect.poll(async () => (await page.getByTestId('rule-edit').count()) === 0 || (await held.isVisible())).toBe(true)
      if (await held.isVisible()) await page.getByTestId('rule-edit-save').click()
      await expect(page.getByTestId('rule-edit')).toHaveCount(0)
    }
    await save()

    const row = page.getByTestId('alerting-rules-row').filter({ hasText: name })
    await row.getByTestId('alerting-rules-edit').click()
    await page.getByTestId('rule-edit-expr-0').fill('vector(1) > 3')
    await save()
    await expect(row).toContainText('vector(1) > 3')

    await row.getByTestId('alerting-rules-delete').click()
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(row).toHaveCount(0)
  })

  test('a rule no Prometheus would read is held until Save is pressed again', async ({ page, request }) => {
    const run = kubectl()
    test.skip(!run, 'no kubeconfig of the run\'s kind cluster')
    // a Prometheus already there is left as it is; the check below says whether one of them would read the rule
    const made = !run!(['get', 'prometheuses.monitoring.coreos.com', '-A', '-o', 'name']).trim()
    if (made) run!(['apply', '-f', '-'], DEAF)
    try {
      const body = { namespace: 'default', name: heldName, labels: {}, rules: [{ alert: 'KubeastE2EHeld', expr: 'vector(1) > 2', for: '5m', severity: 'warning', summary: '', description: '', runbook: '' }], resourceVersion: '', source: 'screen', ruleKeys: [] }
      const check = await (await request.post(`/api/v1/alerting/rules/check?cluster=${cluster}`, { headers: bearer(admin), data: body })).json()
      test.skip(!check.warnings?.some((w: { code: string }) => w.code === 'selector_mismatch'), 'a Prometheus of this cluster selects a rule with no labels')

      await page.goto(`/alerts?cluster=${cluster}`)
      await page.getByTestId('alert-tab-rules').click()
      await page.getByTestId('alerting-rules-new').click()
      await page.getByTestId('rule-edit-namespace').fill('default')
      await page.getByTestId('rule-edit-name').fill(heldName)
      await page.getByTestId('rule-edit-labels').fill('')
      await page.getByTestId('rule-edit-alert-0').fill('KubeastE2EHeld')
      await page.getByTestId('rule-edit-expr-0').fill('vector(1) > 2')
      await page.getByTestId('rule-edit-save').click()
      await expect(page.getByTestId('rule-edit-held')).toBeVisible()
      const there = () => request.get(`/api/v1/alerting/rules/default/${heldName}?cluster=${cluster}`, { headers: bearer(admin) })
      expect((await there()).status()).toBe(404)
      await page.getByTestId('rule-edit-save').click()
      await expect(page.getByTestId('rule-edit')).toHaveCount(0)
      expect((await there()).status()).toBe(200)
    } finally {
      if (made) run!(['delete', 'prometheuses.monitoring.coreos.com', 'kubeast-e2e-deaf', '-n', 'default', '--ignore-not-found'])
    }
  })
})
