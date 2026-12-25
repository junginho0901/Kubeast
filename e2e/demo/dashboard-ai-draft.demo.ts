import { expect, test } from '@playwright/test'

import { XRW, beat, clip } from './clip'
import { removeDashboards } from './dashboards'

// A new dashboard described in words: the AI's plan, the draft put into the editor, renamed and saved by the person.
// One model question. The wait for the plan is cut.

/** The site's step list for this clip (site/index.html holds the shown copy). */
export const stepText = {
  write: { en: 'Write what you want to see', ko: '보고 싶은 것을 적습니다' },
  plan: { en: 'The AI tries each query and shows a plan', ko: 'AI가 질의를 돌려 보고 계획을 보여 줍니다' },
  editor: { en: 'Put it into the editor', ko: '편집기에 넣어 확인합니다' },
  save: { en: 'You save it', ko: '저장은 사람이 합니다' },
}

const TITLE = 'Shop pods at a glance'

test('dashboard-ai-draft', async ({ page, playwright, baseURL }) => {
  test.setTimeout(600_000)
  const c = await clip(page, 'dashboard-ai-draft')
  const admin = await playwright.request.newContext({ baseURL, storageState: '.auth/user.json', extraHTTPHeaders: XRW })
  try {
    await removeDashboards(admin, TITLE)
    await page.goto('/dashboards?cluster=default')
    await expect(page.getByTestId('dashboards-new')).toBeVisible({ timeout: 20_000 })
    await page.waitForLoadState('networkidle')
    await c.show()
    c.step('write')
    await beat(page, 1000)
    await page.getByTestId('dashboards-new').click()
    const text = page.getByTestId('ai-draft-text')
    await expect(text).toBeVisible({ timeout: 20_000 })
    await beat(page, 800)
    await text.pressSequentially('Restarts, CPU and memory of the pods in shop, last hour', { delay: 35 })
    await beat(page, 600)
    await page.getByTestId('ai-draft-run').click()
    await beat(page, 1200)
    c.hide()

    const use = page.getByTestId('ai-draft-use')
    await expect(use.or(page.getByTestId('ai-draft-failed'))).toBeVisible({ timeout: 300_000 })
    await expect(use).toBeVisible()
    const plan = page.getByTestId('ai-draft-plan')
    await plan.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await c.show()
    c.step('plan')
    await beat(page, 4500)
    await use.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }))
    await beat(page, 800)
    await use.click()
    await expect(page.getByTestId('ai-draft-loaded')).toBeVisible({ timeout: 20_000 })
    c.step('editor')
    await beat(page, 3500)

    c.step('save')
    await page.getByTestId('editor-tab-settings').click()
    const title = page.getByTestId('settings-title')
    await title.fill('')
    await title.pressSequentially(TITLE, { delay: 40 })
    await beat(page, 800)
    await page.getByTestId('editor-save').click()
    await expect(page.getByTestId('editor-save-dialog')).toBeVisible()
    await beat(page, 800)
    await page.getByTestId('editor-save-confirm').click()
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForLoadState('networkidle')
    await beat(page, 4000)
    await c.save()
  } finally {
    await removeDashboards(admin, TITLE)
    await admin.dispose()
  }
})
