import { readFileSync } from 'node:fs'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// A span's value links (valueLinks of the chart, spanToAddress): over the clickpath seed's trace, a span that holds an attribute one rule names
// shows a link that opens in a new tab with noopener and says where it sends the value. It runs when E2E_CLICKPATH_IDS names the seed's
// ids.json and the cluster's signal links hold at least one value rule; it skips with the reason otherwise (set `valueLinks` in the chart's
// signal links, and give a seeded span the attribute). Written, not run in this wave.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_CLICKPATH_CLUSTER || 'default'
const IDS_FILE = process.env.E2E_CLICKPATH_IDS || ''
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('trace drawer · value links', () => {
  let skip = ''
  let trace = ''

  test.beforeAll(async ({ request }) => {
    if (!IDS_FILE) {
      skip = 'runs over the seed: set E2E_CLICKPATH_IDS to the seed ids.json (seed.py plan)'
      return
    }
    const ids = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as { namespaces: string[]; fixed: Record<string, string> }
    trace = ids.fixed[ids.namespaces[0]]
    const admin = await login(request)
    const lines = await (await request.get(`/api/v1/obs/logsearch/status?${new URLSearchParams({ cluster: CLUSTER, link: 'lines' })}`, { headers: bearer(admin) })).json()
    if (!lines.signalLinks?.spanValues?.length) skip = `the signal links of ${CLUSTER} hold no value rule (chart valueLinks is empty)`
  })

  test.beforeEach(() => { test.skip(!!skip, skip) })

  test('a span with an attribute a rule names gets a link that opens in a new tab and names its host', async ({ page }) => {
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace })}`)
    const rows = page.getByTestId('trace-span-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    const total = await rows.count()
    let found = false
    for (let i = 0; i < Math.min(total, 20) && !found; i++) {
      await rows.nth(i).click()
      found = (await page.getByTestId('span-value-links').count()) > 0
    }
    test.skip(!found, 'no span of the seeded trace holds an attribute a value rule names')
    const link = page.getByTestId('span-value-link').first()
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('href', /^https?:\/\//)
    await expect(link).toHaveAttribute('title', /.+/)
  })
})
