import { test, expect } from '@playwright/test'

// To run: any install. The Issues answer is stood in by the browser, rows carrying a topic as the wider check's do
// (features.issuesWider), so nothing is made in the cluster and the chart's values do not matter.

const issue = (kind: string, id: string) => ({ id, kind, namespace: 'shop', name: 'web', severity: 'warning', reason: 'Unhealthy', message: `${kind} web is not ready`, topic: 'condition', last_seen: new Date().toISOString() })

test('issues grouped by topic: a Deployment and a StatefulSet both named web are told apart on their rows', async ({ page }) => {
  await page.route((u) => u.pathname === '/api/v1/cluster/issues', (route) => route.fulfill({
    json: { window_minutes: 60, generated_at: new Date().toISOString(), issues: [issue('Deployment', 'e2e-dep-web'), issue('StatefulSet', 'e2e-sts-web')] },
  }))
  await page.goto('/?cluster=self')
  await page.locator('button').filter({ hasText: /Check issues|문제\s*확인/i }).first().click()
  await expect(page.getByTestId('issue-row')).toHaveCount(2)
  // by kind the headings name the kind: the rows show none of their own
  await expect(page.getByTestId('issue-row-kind')).toHaveCount(0)
  await page.getByTestId('issues-group-topic').click()
  const kinds = await page.getByTestId('issue-row-kind').allInnerTexts()
  expect(kinds.sort()).toEqual(['Deployment', 'StatefulSet'])
})
