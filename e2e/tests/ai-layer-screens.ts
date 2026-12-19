import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Page } from '@playwright/test'

import { sidebarHrefs } from './sidebar'

// The screens the floating chat's checks open (floating-context.spec.ts, ai-layers-every-screen.spec.ts), read from the
// app's own sidebar config: every `href` in the console module's menus (sidebar.ts), the entries a feature or a
// permission shows included. A screen added to the sidebar is checked from then on, unless ai-layer-exempt.json names
// it with a reason and a PR.

export type AILayerExemption = { path: string; reason: string; pr: string }

function readExemptions(): AILayerExemption[] {
  const raw = JSON.parse(readFileSync(join(__dirname, 'ai-layer-exempt.json'), 'utf8')) as { screens: AILayerExemption[] }
  const listed = new Set(sidebarHrefs())
  for (const e of raw.screens) {
    if (!e.path?.startsWith('/') || !e.reason?.trim() || !e.pr?.trim()) {
      throw new Error(`an ai-layer exemption names a path, a reason and a PR: ${JSON.stringify(e)}`)
    }
    if (!listed.has(e.path)) throw new Error(`ai-layer-exempt.json names ${e.path}, which the sidebar no longer lists: take it out`)
  }
  return raw.screens
}

// The screens that send nothing to the floating chat by rule.
export const AI_LAYER_EXEMPT = readExemptions()

// The sidebar's screens the floating chat must be sent data for.
export const aiLayerScreens = (): string[] => sidebarHrefs().filter((href) => !AI_LAYER_EXEMPT.some((e) => e.path === href))

// The second cluster of the dev install (`default`) has Kyverno, metrics-server and OpenCost; `self` has the rest.
const ON_DEFAULT = new Set(['/security/policyreports', '/monitoring', '/cost'])
export const clusterFor = (href: string): string => (ON_DEFAULT.has(href.split('?')[0]) ? 'default' : 'self')

export const visitUrl = (href: string, cluster: string): string => `${href}${href.includes('?') ? '&' : '?'}cluster=${cluster}`

// What a screen needs done after it opens before it shows anything to tell: Advanced Search shows results, and sends its
// layer, once something is searched — `true`, which every object read matches, so its gaps ("N failed", "the first N
// only") and its 0 of an empty read are held as its results are (as number-check-search.spec.ts types it).
export const SEARCH_QUERY = 'true'
export async function prepareScreen(page: Page, href: string): Promise<void> {
  if (href.split('?')[0] === '/cluster/network-path') return traceSomething(page)
  if (href.split('?')[0] !== '/cluster/search') return
  await page.locator('main .monaco-editor').first().click({ timeout: 20_000 })
  await page.keyboard.type(SEARCH_QUERY)
}

// A screen a chart switch hides (the menu entry and the address, features.<name>.enabled of /cluster/features) is NotFound
// on an install with the switch off, so the check does not ask it for data there; with the switch on it is checked as
// any other. A read of the features that fails is not "off": the screen is checked and fails if it is not there.
const SWITCH_OF: Record<string, string> = { '/cluster/network-path': 'networkPath' }
export async function switchedOff(page: Page, href: string, cluster: string): Promise<boolean> {
  const name = SWITCH_OF[href.split('?')[0]]
  if (!name) return false
  const res = await page.request.get(`/api/v1/cluster/features?cluster=${cluster}`, { failOnStatusCode: false })
  if (!res.ok()) return false
  return (await res.json())?.[name]?.enabled !== true
}

// Network Path reads nothing until Trace is pressed: trace the Service every cluster has (default/kubernetes), then wait for
// the answer or the refusal or failure the screen draws, so the layers are held with the read made. The screen's refusal
// and failure are path-refused and path-error (ai-layers-every-screen.spec.ts reads them as its notices).
async function traceSomething(page: Page): Promise<void> {
  await page.getByTestId('path-kind').selectOption('service', { timeout: 30_000 })
  await page.getByTestId('path-namespace').fill('default')
  await page.getByTestId('path-name').fill('kubernetes')
  await page.getByTestId('path-trace').click()
  await page.locator('[data-testid="path-result"], [data-testid="path-error"], [data-testid="path-refused"]').first().waitFor({ timeout: 20_000 })
}
