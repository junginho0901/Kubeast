import { test, expect } from '@playwright/test'
import { login, moduleOff } from './dashboards-ui-support'

// An empty query field shows its placeholder, which is drawn behind the editor: the editor's own grounds must be
// transparent in every colour mode. Explore is read when the dashboards module is on for the cluster.

const MODES = ['default', 'dark', 'light', 'hc', 'carrot', 'carrot-dark', 'green', 'green-dark']

for (const path of ['/explore', '/cluster/search']) {
  for (const mode of MODES) {
    test(`an empty query field shows its placeholder through the editor: ${path} in ${mode}`, async ({ page, request }) => {
      const skip = path === '/explore' ? await moduleOff(request, await login(request)) : ''
      test.skip(!!skip, skip)
      await page.addInitScript((m) => localStorage.setItem('kubeast.colorMode', m), mode)
      await page.goto(path)
      const editor = page.locator(':is(.field, [data-monaco-clear]) .monaco-editor').first()
      await expect(editor).toBeVisible({ timeout: 20_000 })
      const grounds = await editor.evaluate((el) =>
        [el, ...el.querySelectorAll('.monaco-editor-background, .margin')].map((n) => getComputedStyle(n).backgroundColor))
      expect(grounds).toEqual(grounds.map(() => 'rgba(0, 0, 0, 0)'))
    })
  }
}
