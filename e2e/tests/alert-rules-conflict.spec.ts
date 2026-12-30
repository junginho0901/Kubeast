import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { runKind } from './kind-names'
import { skipUnlessKit } from './kit-flag'

// Alerts > Rules with chart alerting.mode b, what alert-rules-edit.spec.ts leaves out: a save over a rule object someone
// else changed (keep mine or take theirs), and one deleted while its window was open. Skipped on an install in another
// mode, without the dashboards module or without the PrometheusRule CRD.

const name = `kubeast-e2e-rc-rule-${Date.now()}`
const MINE = 'vector(1) > 10'
const THEIRS = 'vector(1) > 20'

function kubectl(): ((args: string[]) => string) | null {
  try {
    const kc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-alert-rules-')), 'kubeconfig')
    fs.writeFileSync(kc, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')], { encoding: 'utf8' }), { mode: 0o600 })
    return (args) => execFileSync('kubectl', ['--kubeconfig', kc, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 })
  } catch {
    return null
  }
}

test.describe('a rule object changed while its window is open', () => {
  let admin = ''
  let skip = ''
  let cluster = ''
  let before: Record<string, unknown> = {}
  let k: ((args: string[]) => string) | null = null

  test.beforeAll(async ({ request }) => {
    k = kubectl()
    if (!k) { skip = 'no kubeconfig of the run\'s kind cluster'; return }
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
    const left = await request.get(`/api/v1/alerting/rules/default/${name}?cluster=${cluster}`, { headers: bearer(admin) })
    if (left.ok()) {
      const { input } = await left.json()
      await request.delete(`/api/v1/alerting/rules/default/${name}?cluster=${cluster}&resourceVersion=${input.resourceVersion}`, { headers: bearer(admin) })
    }
    const now = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, version: now.version } })
  })

  const expr = (): string => k!(['get', 'prometheusrule', name, '-n', 'default', '-o', 'jsonpath={.spec.groups[0].rules[0].expr}'])
  const theirExpr = (value: string) =>
    k!(['patch', 'prometheusrule', name, '-n', 'default', '--type=json', '-p', JSON.stringify([{ op: 'replace', path: '/spec/groups/0/rules/0/expr', value }])])

  test('the save is stopped, keeps mine or takes theirs, and makes a deleted object again', async ({ page }) => {
    await page.goto(`/alerts?cluster=${cluster}`)
    await page.getByTestId('alert-tab-rules').click()
    const dialog = page.getByTestId('rule-edit')
    const row = page.getByTestId('alerting-rules-row').filter({ hasText: name })
    // a save Prometheus would not read is held until asked again
    const save = async () => {
      await page.getByTestId('rule-edit-save').click()
      const held = page.getByTestId('rule-edit-held')
      await expect.poll(async () => (await dialog.count()) === 0 || (await held.isVisible())).toBe(true)
      if (await held.isVisible()) await page.getByTestId('rule-edit-save').click()
      await expect(dialog).toHaveCount(0)
    }
    const edit = async () => {
      await row.getByTestId('alerting-rules-edit').click()
      await expect(page.getByTestId('rule-edit-expr-0')).toBeVisible()
    }

    await page.getByTestId('alerting-rules-new').click()
    await page.getByTestId('rule-edit-namespace').fill('default')
    await page.getByTestId('rule-edit-name').fill(name)
    await page.getByTestId('rule-edit-alert-0').fill('KubeastE2EConflict')
    await page.getByTestId('rule-edit-expr-0').fill('vector(1) > 2')
    await save()

    // keep mine
    await edit()
    await page.getByTestId('rule-edit-expr-0').fill(MINE)
    theirExpr(THEIRS)
    await page.getByTestId('rule-edit-save').click()
    await expect(page.getByTestId('rule-edit-stale')).toBeVisible()
    expect(expr(), 'nothing was written over their change').toBe(THEIRS)
    await page.getByTestId('rule-edit-keep').click()
    await expect(page.getByTestId('rule-edit-clashed')).toBeVisible()
    await expect(page.getByTestId('rule-edit-expr-0')).toHaveValue(MINE)
    await expect(dialog).toContainText(THEIRS)
    await save()
    expect(expr()).toBe(MINE)

    // take theirs
    await edit()
    await page.getByTestId('rule-edit-expr-0').fill('vector(1) > 30')
    theirExpr(THEIRS)
    await page.getByTestId('rule-edit-save').click()
    await page.getByTestId('rule-edit-drop').click()
    await expect(page.getByTestId('rule-edit-note')).toBeVisible()
    await expect(page.getByTestId('rule-edit-expr-0')).toHaveValue(THEIRS)
    await page.getByTestId('rule-edit-close').click()
    await expect(dialog).toHaveCount(0)
    expect(expr()).toBe(THEIRS)

    // deleted while the window is open: a save says so first, and the next one makes it again
    await edit()
    await page.getByTestId('rule-edit-expr-0').fill(MINE)
    k!(['delete', 'prometheusrule', name, '-n', 'default', '--wait=true'])
    await page.getByTestId('rule-edit-save').click()
    await expect(page.getByTestId('rule-edit-stale')).toBeVisible()
    await page.getByTestId('rule-edit-keep').click()
    await expect(page.getByTestId('rule-edit-note')).toBeVisible()
    await expect(page.getByTestId('rule-edit-expr-0')).toHaveValue(MINE)
    await save()
    expect(expr()).toBe(MINE)
  })
})
