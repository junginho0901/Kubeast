import { test, expect, type Page } from '@playwright/test'

// To run: any install, signed in as an admin who may list users. The organizations list and the members of the SSO team
// are stood in by the browser (the team-sync switch and 1200 people are not made in any install), so nothing is made or
// left in the cluster or the user table. The page itself (/admin/organizations) is the real one.

const TEAM = { id: 987654, type: 'oidc_team', name: 'e2e-sso-team', external_id: 'e2e-group', members: 1200, created_at: new Date().toISOString() }
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, name: `Person ${i}`, email: `p${i}@example.test` }))
const MEMBERS = (u: URL) => u.pathname === `/api/v1/auth/admin/organizations/${TEAM.id}/members`

async function standInTeam(page: Page) {
  await page.route((u) => u.pathname === '/api/v1/auth/admin/organizations', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [TEAM] }) : route.fallback()))
}
const openTeam = async (page: Page) => {
  await page.goto('/admin/organizations?cluster=self')
  await page.getByTestId(`team-row-${TEAM.name}`).getByRole('button').first().click()
}

test('1200 people, 500 listed: the window says it shows 500 of 1200', async ({ page }) => {
  await standInTeam(page)
  await page.route(MEMBERS, (route) => route.fulfill({ json: people(500) }))
  await openTeam(page)
  await expect(page.getByTestId('org-members-truncated')).toContainText('500 of 1200')
})

test('while the members are read the window says so and shows no count', async ({ page }) => {
  await standInTeam(page)
  await page.route(MEMBERS, async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.fulfill({ json: people(3) }) })
  await openTeam(page)
  await expect(page.getByTestId('org-members-loading')).toBeVisible()
  await expect(page.getByText('(0)')).toHaveCount(0)
  await expect(page.getByTestId('org-members-loading')).toHaveCount(0, { timeout: 10_000 })
})

test('a failed read says why, with no count and no "no members"', async ({ page }) => {
  await standInTeam(page)
  await page.route(MEMBERS, (route) => route.fulfill({ status: 500, json: { detail: 'e2e stand-in: members not readable' } }))
  await openTeam(page)
  await expect(page.getByRole('alert').filter({ hasText: 'members not readable' })).toBeVisible()
  await expect(page.getByText('(0)')).toHaveCount(0)
  await expect(page.getByText('No members in this organization.')).toHaveCount(0)
})
