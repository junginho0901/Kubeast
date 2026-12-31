import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { runKind } from './kind-names'
import { skipUnlessKit } from './kit-flag'

// Alerts > Receivers & routes with chart alerting.mode b, what alert-receivers.spec.ts leaves out: a save over an object
// someone else changed (keep mine or take theirs), a second receiver with the route's default and a matcher, a receiver
// taken out again, and a deleted object made again under its name. Skipped on an install in another mode or without the
// AlertmanagerConfig CRD.

const run = `kubeast-e2e-rc-${Date.now()}`
const clash = `${run}-clash`
const many = `${run}-many`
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

test.describe('changes to the receiver objects of a cluster', () => {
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
    // a cluster whose settings were never saved answers version 0
    if (!cluster || before.version === undefined) return
    const list = await (await request.get(`/api/v1/alerting/receivers?cluster=${cluster}`, { headers: bearer(admin) })).json()
    for (const name of [clash, many]) {
      const left = list.receivers?.find((r: { name: string }) => r.name === name)
      if (left?.resourceVersion) await request.delete(`/api/v1/alerting/receivers/default/${name}?cluster=${cluster}&resourceVersion=${left.resourceVersion}`, { headers: bearer(admin) })
    }
    const now = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, version: now.version } })
  })

  const object = (name: string) => JSON.parse(k!(['get', 'alertmanagerconfig', name, '-n', 'default', '-o', 'json']))
  const channel = (name: string): string => object(name).spec.receivers[0].slackConfigs[0].channel
  const secret = (name: string): Record<string, string> => JSON.parse(k!(['get', 'secret', `kubeast-am-${name}`, '-n', 'default', '-o', 'json'])).data
  const theirChannel = (name: string, value: string) =>
    k!(['patch', 'alertmanagerconfig', name, '-n', 'default', '--type=json', '-p', JSON.stringify([{ op: 'replace', path: '/spec/receivers/0/slackConfigs/0/channel', value }])])

  const open = async (page: Page) => {
    await page.goto(`/alerts?cluster=${cluster}`)
    await page.getByTestId('alert-tab-receivers').click()
  }
  const create = async (page: Page, name: string, hook: string) => {
    await page.getByTestId('alert-receivers-new').click()
    await page.getByTestId('receiver-edit-namespace').fill('default')
    await page.getByTestId('receiver-edit-object').fill(name)
    await page.getByTestId('receiver-edit-name-0').fill('chat')
    await page.getByTestId('receiver-edit-secret-0').fill(hook)
    await page.getByTestId('receiver-edit-channel-0').fill('#first')
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)
  }
  const rowOf = (page: Page, name: string) => page.getByTestId('alert-receivers-row').filter({ hasText: name })

  test('a save over an object changed elsewhere is stopped, and keeps the typed values or takes theirs', async ({ page }) => {
    await open(page)
    await create(page, clash, HOOK)
    const held = secret(clash)
    const row = rowOf(page, clash)

    // keep mine: the same field was changed by both
    await row.getByTestId('alert-receivers-edit').click()
    await page.getByTestId('receiver-edit-channel-0').fill('#mine')
    theirChannel(clash, '#theirs')
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit-stale')).toBeVisible()
    expect(channel(clash), 'nothing was written over their change').toBe('#theirs')
    await expect(page.getByTestId('receiver-edit-save')).toBeDisabled()
    await page.getByTestId('receiver-edit-keep').click()
    await expect(page.getByTestId('receiver-edit-clashed')).toBeVisible()
    await expect(page.getByTestId('receiver-edit-channel-0')).toHaveValue('#mine')
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)
    expect(channel(clash)).toBe('#mine')

    // take theirs: what was typed is dropped, and the stored value stays
    await row.getByTestId('alert-receivers-edit').click()
    await page.getByTestId('receiver-edit-channel-0').fill('#dropped')
    theirChannel(clash, '#theirs-again')
    await page.getByTestId('receiver-edit-save').click()
    await page.getByTestId('receiver-edit-drop').click()
    await expect(page.getByTestId('receiver-edit-note')).toBeVisible()
    await expect(page.getByTestId('receiver-edit-channel-0')).toHaveValue('#theirs-again')
    await expect(page.getByTestId('receiver-edit-stale')).toHaveCount(0)
    await page.getByTestId('receiver-edit-close').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)
    expect(channel(clash)).toBe('#theirs-again')
    expect(secret(clash)).toEqual(held)
  })

  test('a second receiver, the default and a matcher are written, taken out again, and the name is used anew', async ({ page }) => {
    await open(page)
    await create(page, many, HOOK)
    const first = secret(many)
    const row = rowOf(page, many)
    const names = () => (object(many).spec.receivers as { name: string }[]).map((r) => r.name)

    await row.getByTestId('alert-receivers-edit').click()
    await page.getByTestId('receiver-edit-add').click()
    await page.getByTestId('receiver-edit-name-1').fill('pager')
    await page.getByTestId('receiver-edit-secret-1').fill(`${HOOK}/pager`)
    await page.getByTestId('receiver-edit-default-pager').click()
    await page.getByTestId('receiver-edit-matcher-add').click()
    await page.getByTestId('receiver-edit-matcher-name-0').fill('severity')
    await page.getByTestId('receiver-edit-matcher-value-0').fill('critical')
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)
    await expect(row).toContainText('pager')
    await expect(row).toContainText('severity="critical"')
    expect(names()).toEqual(['chat', 'pager'])
    expect(object(many).spec.route.receiver).toBe('pager')
    expect(Object.keys(secret(many))).toHaveLength(2)

    // removing the default leaves the one receiver left as the default; its value goes out of the Secret
    await row.getByTestId('alert-receivers-edit').click()
    await page.getByTestId('receiver-edit-remove-1').click()
    await page.getByTestId('receiver-edit-matcher-remove-0').click()
    await page.getByTestId('receiver-edit-save').click()
    await expect(page.getByTestId('receiver-edit')).toHaveCount(0)
    await expect(row).not.toContainText('pager')
    await expect(row).not.toContainText('severity')
    expect(names()).toEqual(['chat'])
    expect(object(many).spec.route.receiver).toBe('chat')
    expect(Object.keys(secret(many))).toHaveLength(1)

    // deleted, then made again under the same name with another address: nothing of the old one is left
    await row.getByTestId('alert-receivers-delete').click()
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(row).toHaveCount(0)
    expect(() => secret(many)).toThrow()
    await create(page, many, `${HOOK}/anew`)
    await expect(row).toContainText('value stored')
    const anew = secret(many)
    expect(Object.values(anew)).toHaveLength(1)
    expect(Object.values(anew)[0]).not.toBe(Object.values(first)[0])
    expect(Buffer.from(Object.values(anew)[0], 'base64').toString()).toBe(`${HOOK}/anew`)
  })
})
