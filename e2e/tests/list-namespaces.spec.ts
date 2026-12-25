import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect } from '@playwright/test'
import { runKind } from './kind-names'

// Several namespaces on a list: the picker adds a namespace with the box before its name, the address holds ?namespace=a,b,
// the rows are those of both, and a list read for all namespaces is not read again for each choice (the screen cuts the
// rows it has). Pods asks its page once with ?namespaces=a,b and sends no read of its own per namespace.
// Runs on `self` in two namespaces of its run.

const CLUSTER = 'self'
const STAMP = Date.now().toString(36)
const A = `e2e-ns-a-${STAMP}`
const B = `e2e-ns-b-${STAMP}`
const C = `e2e-ns-c-${STAMP}`

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-list-namespaces-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')

test.describe('Several namespaces on a list', () => {
  test.beforeAll(() => {
    for (const ns of [A, B, C]) {
      kubectl(`create namespace ${ns}`)
      kubectl(`-n ${ns} create configmap cm-${ns} --from-literal=k=v`)
    }
  })
  test.afterAll(() => { for (const ns of [A, B, C]) kubectl(`delete namespace ${ns} --ignore-not-found --wait=false`) })

  test('ConfigMaps: two namespaces chosen show the rows of both, read as all once and not per namespace', async ({ page }) => {
    const reads: string[] = []
    page.on('request', (req) => { if (/\/configmaps/.test(req.url()) && req.method() === 'GET') reads.push(req.url()) })
    await page.goto(`/configuration/configmaps?cluster=${CLUSTER}`)
    await expect(page.getByRole('cell', { name: `cm-${A}`, exact: true })).toBeVisible({ timeout: 20_000 })
    const before = reads.length

    await page.getByRole('button', { name: /All namespaces/ }).first().click()
    // the box follows the address, so it is checked a moment after the press: press, then wait for it
    await page.getByRole('checkbox', { name: A, exact: true }).click()
    await expect(page.getByRole('checkbox', { name: A, exact: true })).toBeChecked()
    await page.getByRole('checkbox', { name: B, exact: true }).click()
    await expect(page.getByRole('checkbox', { name: B, exact: true })).toBeChecked()
    await expect(page).toHaveURL(new RegExp(`namespace=${A}%2C${B}|namespace=${A},${B}`))
    await expect(page.getByRole('cell', { name: `cm-${A}`, exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: `cm-${B}`, exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: `cm-${C}`, exact: true })).toHaveCount(0)
    // the button says how many
    await expect(page.getByRole('button', { name: '2 namespaces' })).toBeVisible()
    // A alone is a read of that namespace; from two on the list is read once as all and filtered, never per namespace B or C
    const after = reads.slice(before).map((u) => new URL(u).pathname)
    expect(after.filter((p) => p.includes(B) || p.includes(C)), 'no read names a second namespace').toEqual([])
    expect(after.filter((p) => p.endsWith('/configmaps/all')), 'the two are read as all, once').toHaveLength(1)

    // a name pressed is that one alone
    // the menu stays open while boxes are ticked
    await page.getByRole('button', { name: C, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`namespace=${C}$`))
    await expect(page.getByRole('cell', { name: `cm-${C}`, exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: `cm-${A}`, exact: true })).toHaveCount(0)
  })

  test('Pods: the page is asked once with the namespaces, as the address names them', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (req) => { if (/\/cluster\/pods\/page/.test(req.url())) asked.push(req.url()) })
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${B},${A}`)
    await expect.poll(() => asked.length, { timeout: 20_000 }).toBeGreaterThan(0)
    const first = new URL(asked[0])
    // sorted, so the same choice in another order is one answer on the server
    expect(first.searchParams.get('namespaces')).toBe([A, B].sort().join(','))
    expect(first.searchParams.get('namespace')).toBeNull()
  })

  test('Cluster View shows one namespace: a list in the address is read as all and taken out of it', async ({ page }) => {
    await page.goto(`/cluster-view?cluster=${CLUSTER}&namespace=${A},${B}`)
    await expect(page).toHaveURL((url) => !url.searchParams.has('namespace'), { timeout: 15_000 })
  })
})
