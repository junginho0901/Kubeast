import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// A value change whose pre-upgrade hook never ends: the window says the hook did not finish, and once the release is read
// as failed it offers a new preview of the same values and sends them again. The release is the run's own (a ConfigMap
// and a hook Job that sleeps). It waits out the install's features.helmReleases.hookTimeout twice, so it skips unless
// that is 90 seconds or less.

const run = Date.now().toString(36)
const NS = `e2e-helmhook-${run}`
const RELEASE = 'hang'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-helm-hook-'))
const kubeconfig = path.join(dir, 'kubeconfig')
const exec = (bin: string, args: string[]) => execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 })

function hookSeconds(): number {
  try {
    fs.writeFileSync(kubeconfig, exec('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')]), { mode: 0o600 })
    const values = JSON.parse(exec('helm', ['--kubeconfig', kubeconfig, '-n', process.env.E2E_HELM_NAMESPACE || 'kubeast', 'get', 'values', process.env.E2E_HELM_RELEASE || 'kubeast', '-a', '-o', 'json']))
    const said = String(values.features?.helmReleases?.hookTimeout ?? '5m')
    return [...said.matchAll(/(\d+)([hms])/g)].reduce((n, m) => n + Number(m[1]) * { h: 3600, m: 60, s: 1 }[m[2] as 'h' | 'm' | 's'], 0)
  } catch {
    return 0
  }
}

function chart(): string {
  const root = path.join(dir, 'chart')
  fs.mkdirSync(path.join(root, 'templates'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Chart.yaml'), 'apiVersion: v2\nname: hang\nversion: 0.1.0\n')
  fs.writeFileSync(path.join(root, 'values.yaml'), 'v: "1"\n')
  fs.writeFileSync(path.join(root, 'templates/cm.yaml'), 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: hang-cm\ndata:\n  v: {{ .Values.v | quote }}\n  extra: {{ .Values.extra | default "none" | quote }}\n')
  fs.writeFileSync(path.join(root, 'templates/hook.yaml'), 'apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: hang-pre-upgrade\n  annotations:\n    helm.sh/hook: pre-upgrade\n    helm.sh/hook-delete-policy: before-hook-creation\nspec:\n  template:\n    spec:\n      restartPolicy: Never\n      containers:\n        - name: wait\n          image: busybox:1.36\n          command: ["sleep", "3600"]\n')
  return root
}

const textEnd = async (page: Page) => ((await page.evaluate(() => navigator.userAgent.includes('Macintosh'))) ? 'Meta+ArrowDown' : 'Control+End')

test.describe('a value change whose hook never ends', () => {
  const seconds = hookSeconds()
  const skip = !seconds ? 'no kubeconfig or release values of the run\'s kind cluster' : seconds > 90 ? `features.helmReleases.hookTimeout is ${seconds} s` : ''

  test.beforeAll(() => {
    if (skip) return
    exec('helm', ['--kubeconfig', kubeconfig, 'install', RELEASE, chart(), '-n', NS, '--create-namespace', '--set', 'v=1'])
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test.afterAll(() => {
    if (skip) return
    exec('helm', ['--kubeconfig', kubeconfig, 'uninstall', RELEASE, '-n', NS, '--no-hooks', '--ignore-not-found'])
    exec('kubectl', ['--kubeconfig', kubeconfig, 'delete', 'namespace', NS, '--ignore-not-found', '--wait=true', '--timeout=90s'])
  })

  const history = (): { revision: number; status: string }[] =>
    JSON.parse(exec('helm', ['--kubeconfig', kubeconfig, 'history', RELEASE, '-n', NS, '-o', 'json']))

  test('the window says so, previews again and applies the same values again', async ({ page }) => {
    test.setTimeout(seconds * 2_000 + 180_000)
    const late = { timeout: seconds * 1000 + 60_000 }
    await page.goto(`/helm/releases/${NS}/${RELEASE}?cluster=self`)
    await page.getByRole('button', { name: /^values$/i }).click({ timeout: 30_000 })
    await page.getByRole('button', { name: /^(edit values|values 편집)$/i }).click()
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('v:', { timeout: 30_000 })
    await page.locator('.monaco-editor').first().click()
    await page.keyboard.press(await textEnd(page))
    await page.keyboard.press('Enter')
    await page.keyboard.type('extra: again')
    await page.getByTestId('helm-upgrade').click()
    const apply = page.getByTestId('helm-upgrade-confirm')
    await expect(apply).toBeEnabled({ timeout: 30_000 })
    const dialog = page.getByRole('dialog')
    await apply.click()
    await expect(dialog).toContainText('A hook did not finish in time.', late)
    await expect.poll(() => history().at(-1), late).toMatchObject({ revision: 2, status: 'failed' })

    // the failed revision holds these values: a new preview, then the same values again
    await page.getByTestId('helm-upgrade-preview-again').click(late)
    await expect(dialog).toContainText('revision 2')
    await expect(apply).toBeEnabled()
    await expect(dialog).not.toContainText('A hook did not finish in time.')
    await apply.click()
    await expect.poll(() => history().at(-1), late).toMatchObject({ revision: 3, status: 'failed' })
    expect(JSON.parse(exec('helm', ['--kubeconfig', kubeconfig, 'get', 'values', RELEASE, '-n', NS, '--revision', '3', '-o', 'json']))).toMatchObject({ extra: 'again' })
    await expect(dialog).toContainText('A hook did not finish in time.', late)
  })
})
