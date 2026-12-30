import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { runKind } from './kind-names'
import { skipUnlessKit } from './kit-flag'

// Alerts > Receivers & routes with chart alerting.mode b: a receiver object is made, edited without typing its value again
// and deleted, and its Secret follows it. Skipped on an install in another mode or without the AlertmanagerConfig CRD.

const name = `kubeast-e2e-recv-${Date.now()}`
const HOOK = 'https://hooks.example.invalid/e2e'

function kubectl(): ((args: string[]) => string) | null {
  try {
    const kc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-alert-receivers-')), 'kubeconfig')
    fs.writeFileSync(kc, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')], { encoding: 'utf8' }), { mode: 0o600 })
    return (args) => execFileSync('kubectl', ['--kubeconfig', kc, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 })
  } catch {
    return null
  }
}

test.describe('the receiver objects of a cluster', () => {
  let admin = ''
  let skip = ''
  let cluster = ''
  let before: Record<string, unknown> = {}

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    if (features?.alerting?.mode !== 'b') { skip = 'alerting.mode is not b'; return }
    const list = await (await request.get('/api/v1/clusters?accessibleOnly=true', { headers: bearer(admin) })).json()
    cluster = list.items[0].id
    before = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, am_target: 'alertmanagerconfig' } })
    const receivers = await (await request.get(`/api/v1/alerting/receivers?cluster=${cluster}`, { headers: bearer(admin) })).json()
    if (receivers.warnings?.includes('no_alertmanagerconfig_crd')) skip = 'no AlertmanagerConfig CRD'
  })

  test.beforeEach(() => {
    skipUnlessKit('E2E_ALERTING_B', skip)
  })

  test.afterAll(async ({ request }) => {
    if (!cluster || !before.version) return
    const list = await (await request.get(`/api/v1/alerting/receivers?cluster=${cluster}`, { headers: bearer(admin) })).json()
    const left = list.receivers?.find((r: { name: string }) => r.name === name)
    if (left?.resourceVersion) await request.delete(`/api/v1/alerting/receivers/default/${name}?cluster=${cluster}&resourceVersion=${left.resourceVersion}`, { headers: bearer(admin) })
    const now = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, version: now.version } })
  })

  test('are made, edited keeping the value, and deleted', async ({ page }) => {
    const run = kubectl()
    await page.goto(`/alerts?cluster=${cluster}`)
    await page.getByTestId('alert-tab-receivers').click()
    await page.getByTestId('alert-receivers-new').click()
    await page.getByTestId('receiver-edit-namespace').fill('default')
    await page.getByTestId('receiver-edit-object').fill(name)
    await page.getByTestId('receiver-edit-name-0').fill('chat')
    await page.getByTestId('receiver-edit-secret-0').fill(HOOK)
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)

    const row = page.getByTestId('alert-receivers-row').filter({ hasText: name })
    await expect(row).toContainText('value stored')
    await expect(page.getByTestId('alert-receivers')).not.toContainText(HOOK)
    const stored = () => run!(['get', 'secret', `kubeast-am-${name}`, '-n', 'default', '-o', 'jsonpath={.data}'])
    const held = run ? stored() : ''

    await row.getByTestId('alert-receivers-edit').click()
    await expect(page.getByTestId('receiver-edit-secret-0')).toHaveValue('')
    await expect(page.getByTestId('receiver-edit-stored-0')).toBeVisible()
    await page.getByTestId('receiver-edit-channel-0').fill('#e2e')
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)
    await expect(row).toContainText('#e2e')
    if (run) expect(stored()).toBe(held)

    await row.getByTestId('alert-receivers-delete').click()
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(row).toHaveCount(0)
    if (run) expect(() => stored()).toThrow()
  })
})
