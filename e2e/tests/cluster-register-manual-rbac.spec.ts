import { test, expect, type APIRequestContext } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, bearer, login } from './dashboards-crud-support'

// Register cluster > External > Prepare the cluster, the by-hand way: the RBAC and the credential the panel shows and
// downloads are what GET /api/v1/clusters/target-rbac answers, and an EKS exec kubeconfig whose Test connection fails
// still gets the access entry command, built from the cluster name and role the kubeconfig names. The cluster the
// kubeconfig points at does not exist: nothing is registered and no cluster is asked.

const EKS_CLUSTER = 'prod-e2e'
const EKS_ROLE = 'arn:aws:iam::123456789012:role/kubeast-target-e2e'

const FAKE_EKS_KUBECONFIG = `apiVersion: v1
kind: Config
clusters:
- name: c
  cluster:
    server: https://127.0.0.1:1
contexts:
- name: c
  context: {cluster: c, user: u}
current-context: c
users:
- name: u
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: aws-iam-authenticator
      args: [token, -i, ${EKS_CLUSTER}, -r, ${EKS_ROLE}]
      interactiveMode: Never
`

test.describe.configure({ mode: 'serial' })

test.describe('register cluster: the Prepare the cluster panel', () => {
  let rbac = ''
  let credential = ''

  test.beforeAll(async ({ request }: { request: APIRequestContext }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const res = await request.get('/api/v1/clusters/target-rbac', { headers: bearer(admin) })
    expect(res.status(), await res.text()).toBe(200)
    const body = await res.json()
    test.skip(body.available !== true, `the chart does not render the RBAC text on this install: ${body.reason ?? ''}`)
    rbac = body.rbac
    credential = body.credential
    expect(rbac.trim(), 'the answer holds the RBAC').not.toBe('')
    expect(credential.trim(), 'the answer holds the credential').not.toBe('')
  })

  test('the text on the screen and the downloaded files are what the API answers', async ({ page }) => {
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId('register-cluster-btn').click(ACT)
    const dialog = page.getByTestId('register-cluster-dialog')
    await expect(dialog).toBeVisible(ACT)
    await dialog.getByTestId('register-prepare-toggle').click(ACT)
    await expect(dialog.getByTestId('register-prepare-panel')).toBeVisible(ACT)

    for (const [tab, file, expected] of [
      ['rbac', 'kubeast-rbac.yaml', rbac],
      ['credential', 'kubeast-credential.yaml', credential],
    ] as const) {
      await dialog.getByTestId(`register-prepare-tab-${tab}`).click(ACT)
      expect(await dialog.getByTestId('register-prepare-text').textContent(), `${tab} text on the screen`).toBe(expected)
      const [download] = await Promise.all([page.waitForEvent('download', ACT), dialog.getByTestId('register-prepare-download').click(ACT)])
      expect(download.suggestedFilename()).toBe(file)
      const stream = await download.createReadStream()
      const chunks: Buffer[] = []
      for await (const chunk of stream) chunks.push(Buffer.from(chunk))
      expect(Buffer.concat(chunks).toString('utf8'), `${tab} downloaded file`).toBe(expected)
    }
    // no apply command names a kubeconfig context that was not typed
    await dialog.getByTestId('register-prepare-tab-rbac').click(ACT)
    await expect(dialog.getByTestId('register-prepare-command-rbac-0')).toHaveText('kubectl --context <context> apply -f kubeast-rbac.yaml', ACT)
    await dialog.getByTestId('register-prepare-context').fill('e2e-ctx')
    await expect(dialog.getByTestId('register-prepare-command-rbac-0')).toHaveText('kubectl --context e2e-ctx apply -f kubeast-rbac.yaml', ACT)
  })

  test('an EKS kubeconfig whose Test fails still gets the access entry command with its name and role', async ({ page }) => {
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId('register-cluster-btn').click(ACT)
    const dialog = page.getByTestId('register-cluster-dialog')
    await expect(dialog).toBeVisible(ACT)
    await dialog.getByTestId('register-prepare-toggle').click(ACT)
    await expect(dialog.getByTestId('register-prepare-panel')).toBeVisible(ACT)
    // before any Test there is no access entry command
    await expect(dialog.getByTestId('register-prepare-eks-entry')).toHaveCount(0)

    await dialog.getByTestId('register-name').fill('e2e-eks-fake')
    await dialog.locator('textarea').fill(FAKE_EKS_KUBECONFIG)
    await dialog.getByRole('button', { name: 'Test connection' }).click(ACT)
    await expect(dialog.getByTestId('register-test-result')).toBeVisible({ timeout: 60_000 })
    // the Test failed: Register stays disabled, and the command is there all the same
    await expect(dialog.getByTestId('register-submit')).toBeDisabled(ACT)
    await expect(dialog.getByTestId('register-prepare-eks-entry')).toHaveText(
      `aws eks create-access-entry --cluster-name ${EKS_CLUSTER} --principal-arn ${EKS_ROLE} --kubernetes-groups kubeast:impersonator`,
      ACT,
    )
    await dialog.getByRole('button', { name: 'Cancel' }).click(ACT)
  })
})
