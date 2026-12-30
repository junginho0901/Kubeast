import { test, expect } from '@playwright/test'

// the address the screen calls
import { POD_MAP_PATH } from '../../frontend/src/services/api/podMapPath'

// Infra Map's list says what the API says: the nodes listed, and the pods of each namespace.

const INFRA_MAP = { path: '/infra-map', cluster: 'self' }

test('Infra Map counts the nodes and the pods of each namespace as the API does', async ({ page }) => {
  const api = async (p: string) => (await page.request.get(`${p}?cluster=${INFRA_MAP.cluster}`)).json()
  await page.addInitScript(() => { try { localStorage.setItem('i18nextLng', 'en') } catch { /* private mode */ } })
  await page.goto(`${INFRA_MAP.path}?cluster=${INFRA_MAP.cluster}`)
  const list = page.getByTestId('infra-map-namespaces')
  await expect(list).toBeVisible({ timeout: 30_000 })

  const nodes = (await api('/api/v1/cluster/nodes')) as unknown[]
  await expect(page.getByText(new RegExp(`^Nodes\\s*${nodes.length}$`))).toBeVisible()
  const map = (await api(`/api/v1${POD_MAP_PATH}`)) as { namespaces: string[]; pods: [string, number][] }
  for (const [i, namespace] of map.namespaces.entries()) {
    const count = map.pods.filter((p) => p[1] === i).length
    // the name and its count are two elements with no space between their texts, after the sign of a warning or an error
    await expect(list.getByRole('listitem').filter({ has: page.getByTitle(namespace, { exact: true }) })).toHaveText(new RegExp(`${namespace}\\s*${count} pods?$`))
  }
})
