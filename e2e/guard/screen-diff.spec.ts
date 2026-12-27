import fs from 'node:fs'
import path from 'node:path'

import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

import { comparePictures, compileIntended, intendedWithin, boxesOf, mergeBoxes, saysLoading, type Box, type IntendedRule } from './screen-compare'
import { CLUSTER, DRAWER, DRAWER_KINDS, DRAWERS, BASE, ROLES, SIDEBAR, applyFixtures, drawerTargets, openCluster, quiet, removeFixtures, track, type Tracker } from './shared'

// Safety net (b), the screen comparison: the build under test against the build it replaces, picture by picture. Every
// sidebar screen, /account and a drawer of every kind on self in each of the three colour modes both builds have (High contrast is left out: the build it replaces has no such mode, so every picture of it would differ), and the sidebar on default and
// test2, opened on both builds at the same moment with the clock fixed. Two pictures that differ are looked at again
// (old, new, old: old differing from itself is noise) and, a minute later when each build's cache has expired, once
// more; what still differs fails unless screen-diff-intended.json names it with a reason and a PR. A rule there that
// names an element (within) covers only it, and the rest of that screen is compared. A selector in
// screen-diff-masks.json covers a value that moves by itself, with why. An element is covered where either build has it
// (the box of the old one and the new one joined), so a change in its size is not read as a change of the screen.
// The rules in screen-diff-intended.json assume the alpha switches are off, as the chart has them: features.networkPath
// (the sidebar then has no Network Path entry and /cluster/network-path is NotFound in both builds) and
// features.timelineDiff (no "Show changes" line on a Change History revision). The run stops, saying so, when either is
// on, so install the build under test with both off. A cluster named in OTHER_CLUSTERS that is not registered on both
// builds is skipped with that reason; the screen would otherwise be the default cluster's under another name.
// Needs scripts/before-stack.sh up <tag>, E2E_BEFORE_URL and E2E_SCREEN_DIFF=1; E2E_DIFF_OUT keeps the table and the
// pictures of each difference in a directory.

const BEFORE = (process.env.E2E_BEFORE_URL || '').replace(/\/$/, '')
const OUT = process.env.E2E_DIFF_OUT || ''
const read = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8')) as T
const INTENDED = read<{ rules: IntendedRule[] }>('screen-diff-intended.json').rules
const intended = compileIntended(INTENDED)
const within = intendedWithin(INTENDED)
const MASKS = read<{ rules: { screen: string; selector: string; why: string }[] }>('screen-diff-masks.json').rules.map((r) => ({ ...r, screen: new RegExp(r.screen) }))
const MODES = ['default', 'dark', 'light', 'hc'] as const
const OTHER_CLUSTERS = ['default', 'test2']
const VIEWPORT = { width: 1440, height: 1600 }
const PAIRS_AT_ONCE = 3
const SECOND_LOOK_MS = 65_000
// E2E_SCREEN_ONLY=<regular expression> compares only the screens it matches, to look at one again
const ONLY = process.env.E2E_SCREEN_ONLY ? new RegExp(process.env.E2E_SCREEN_ONLY) : null

type Mode = (typeof MODES)[number]
type Job = { id: string; mode: Mode; url: string; drawer: boolean; skip?: string }
type Row = { id: string; verdict: 'same' | 'noise' | 'real' | 'intended' | 'skipped'; pixels: number; box: unknown; size: string; why?: string; pr?: string; unsettled?: string[]; covered?: boolean }

test.use({ trace: 'off', screenshot: 'off' }) // this net's own pictures are its record

const withCluster = (p: string, cluster: string) => `${p}${p.includes('?') ? '&' : '?'}cluster=${cluster}`

function jobs(node: string, registered: Set<string>): Job[] {
  const list: Job[] = []
  for (const mode of MODES) {
    for (const p of [...new Set(SIDEBAR), '/account']) list.push({ id: `${mode} · ${p} on ${CLUSTER}`, mode, url: withCluster(p, CLUSTER), drawer: false })
    for (const [kind, d] of Object.entries(DRAWERS)) {
      if ('skip' in d) continue
      for (const t of drawerTargets(kind, d, ROLES[0], node)) {
        const api = t.api ? `&detailApi=${encodeURIComponent(t.api)}` : ''
        list.push({ id: `${mode} · drawer ${kind} (${t.view})`, mode, url: `/account?cluster=${CLUSTER}&detail=${encodeURIComponent(t.ref)}${api}`, drawer: true })
      }
    }
  }
  for (const cluster of OTHER_CLUSTERS) {
    const skip = registered.has(cluster) ? {} : { skip: `skipped: the cluster ${cluster} is not registered on both builds, so its screen would be the default cluster's` }
    for (const p of [...new Set(SIDEBAR)]) list.push({ id: `default · ${p} on ${cluster}`, mode: 'default', url: withCluster(p, cluster), drawer: false, ...skip })
  }
  return list
}

// Settings (also under every drawer) shows its sections and what follows them together, once their reads answered
const SECTIONS = '[data-testid="account-sections"]'

async function settled(page: Page, t: Tracker, job: Job): Promise<boolean> {
  const drawn = !job.url.startsWith('/account') || await page.locator(`${SECTIONS}:not(.hidden)`).waitFor({ state: 'attached', timeout: 5_000 }).then(() => true, () => false)
  return (await quiet(page, t, 500)) && drawn && (await notLoading(page))
}

// A spinner outside the sidebar, or a line that says it is loading, is a screen still reading: its code (script chunks)
// and the live lists (WebSocket) are not among the requests quiet() counts. Waits for it to go, up to 8 s.
async function notLoading(page: Page): Promise<boolean> {
  const end = Date.now() + 8_000
  while (Date.now() < end) {
    const loading = await page.evaluate(() => {
      // not the sidebar, and not a pod's own mark in Cluster View (Terminating, ContainerCreating: podHealth.tsx), which
      // spins for as long as such a pod exists
      const podMark = '.h-5.w-5.rounded-full.border-2.border-t-transparent:is(.border-fg-warning, .border-fg-brand), [data-pod-mark]'
      const spinning = [...document.querySelectorAll(`.animate-spin:not(${podMark})`)].some((e) => !e.closest('nav, aside') && (e as HTMLElement).getClientRects().length > 0)
      return { spinning, text: document.body.innerText }
    })
    // A page with nothing on it yet is still reading too. So a screen that blanks for a moment while it opens is waited
    // out here and not reported: this comparison is not where that is caught.
    if (!loading.spinning && !saysLoading(loading.text) && loading.text.trim().length >= 20) return true
    await page.waitForTimeout(200)
  }
  return false
}

// Whether the page had stopped reading before its picture, waiting once more when it had not
async function open(page: Page, base: string, job: Job): Promise<boolean> {
  const t = track(page)
  await page.goto(base + job.url)
  t.last = Date.now()
  if (job.drawer) {
    await quiet(page, t, 500)
    await page.locator(DRAWER).last().waitFor({ state: 'visible', timeout: 20_000 })
  }
  return (await settled(page, t, job)) || settled(page, t, job)
}

// A graph lays itself out some time after its data came, and on a busy machine two pictures can match before that.
async function graphAtRest(page: Page): Promise<void> {
  const viewport = page.locator('.react-flow__viewport').first()
  if ((await viewport.count()) === 0) return
  const end = Date.now() + 15_000
  let last: string | null = null
  let since = Date.now()
  while (Date.now() < end && Date.now() - since < 1_500) {
    const now = await viewport.getAttribute('style')
    if (now !== last) {
      last = now
      since = Date.now()
    }
    await page.waitForTimeout(100)
  }
}

const COVER = 'data-screen-cover'
const covered = (job: Job): string[] => [...MASKS.filter((m) => m.screen.test(job.id)).map((m) => m.selector), ...within(job.id)]

// Covers each element a mask or a within rule names with one grey box on both pages, the box of the two builds' elements
// joined, so an element that is bigger in one build is covered to the same size in both.
// The boxes are taken with one evaluateAll per selector, all at that moment: a box asked of each found element on its
// own waits for an element that a redraw has removed in between (a value that appears and goes, as the health check's
// time on Clusters) until the 15 s timeout, and the screen fails to open. An element not there at that moment is not
// covered, and a selector that matched nothing on either page is put in `empty`, which the report lists.
const emptyCovers = new Map<string, Set<string>>()
async function cover(pages: [Page, Page], job: Job): Promise<void> {
  const drawn: Box[] = []
  const empty = new Set<string>()
  for (const selector of covered(job)) {
    const [a, b] = [await boxesOf(pages[0], selector), await boxesOf(pages[1], selector)]
    if (a.length + b.length === 0) empty.add(selector)
    drawn.push(...mergeBoxes(a, b))
  }
  emptyCovers.set(job.id, empty)
  for (const page of pages) {
    await page.evaluate(({ boxes, attr }) => {
      document.querySelectorAll(`[${attr}]`).forEach((e) => e.remove())
      for (const b of boxes) {
        const d = document.createElement('div')
        d.setAttribute(attr, '')
        d.style.cssText = `position:fixed;left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px;background:#808080;z-index:2147483647;pointer-events:none`
        document.body.appendChild(d)
      }
    }, { boxes: drawn, attr: COVER })
  }
}

// A picture once two in a row are the same, or the last of six.
async function steady(page: Page, job: Job, pair: [Page, Page]): Promise<Buffer> {
  await graphAtRest(page)
  let last: Buffer | null = null
  for (let i = 0; i < 6; i++) {
    await cover(pair, job)
    const shot = await page.screenshot({ animations: 'disabled', caret: 'hide' })
    if (last?.equals(shot)) return shot
    last = shot
    await page.waitForTimeout(400)
  }
  return last!
}

function keepPictures(job: Job, pictures: Record<string, Buffer | null>): void {
  if (!OUT) return
  const name = job.id.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const dir = path.join(OUT, 'pictures')
  fs.mkdirSync(dir, { recursive: true })
  for (const [kind, picture] of Object.entries(pictures)) if (picture) fs.writeFileSync(path.join(dir, `${name}.${kind}.png`), picture)
}

async function look(context: BrowserContext, compare: Page, job: Job): Promise<Row> {
  if (job.skip) {
    console.log(`${job.id}: ${job.skip}`)
    return { id: job.id, verdict: 'skipped', pixels: 0, box: null, size: '', why: job.skip }
  }
  const [old, fresh] = [await context.newPage(), await context.newPage()]
  try {
    const done = await Promise.all([open(old, BEFORE, job), open(fresh, BASE, job)])
    // a build that does not put the mode on <html> reads it as default (0.8.3 knows no contrast): its picture would be
    // the default colours, so the mode is skipped with its reason and not compared
    const modeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.colorMode ?? 'default')
    if (job.mode === 'hc') {
      // the new build must have it: one that cannot set contrast would compare default colours and read as the same
      if ((await modeOf(fresh)) !== 'hc') throw new Error('the new build does not put contrast on <html data-color-mode>')
      if ((await modeOf(old)) !== 'hc') {
        const why = 'skipped: the old build does not put contrast on <html data-color-mode>'
        console.log(`${job.id}: ${why}`)
        return { id: job.id, verdict: 'skipped', pixels: 0, box: null, size: '', why }
      }
    }
    const unsettled = (['old', 'new'] as const).filter((_, i) => !done[i])
    const kept = unsettled.length > 0 ? { unsettled } : {}
    // a screen that drew nothing is no comparison: both builds failing the same way must not pass
    const text = await fresh.locator('body').innerText()
    if (text.trim().length < 20) throw new Error('the new build drew nothing')
    const pair: [Page, Page] = [old, fresh]
    const a = await steady(old, job, pair)
    const b = await steady(fresh, job, pair)
    const first = await comparePictures(compare, a, b)
    const hasCover = covered(job).length > 0
    if (first.pixels === 0) {
      // two pages that both had not finished reading look the same, and that is no comparison
      if (unsettled.length === 2) throw new Error('both builds were still reading when pictured')
      return { id: job.id, verdict: 'same', pixels: 0, box: null, size: first.size, covered: hasCover, ...kept }
    }
    const again = await steady(old, job, pair)
    const self = await comparePictures(compare, a, again)
    if (self.pixels > 0) {
      // the new build's picture is kept too: a difference may hide in what moved
      keepPictures(job, { old: a, again, new: b, marked: self.marked })
      return { id: job.id, verdict: 'noise', pixels: self.pixels, box: self.box, size: self.size, covered: hasCover, ...kept }
    }
    keepPictures(job, { old: a, new: b, marked: first.marked })
    return { id: job.id, verdict: 'real', pixels: first.pixels, box: first.box, size: first.size, covered: hasCover, ...kept }
  } finally {
    await Promise.all([old.close(), fresh.close()])
  }
}

function table(rows: Row[], failed: string[], notRegistered: string[]): string {
  const count = (v: Row['verdict']) => rows.filter((r) => r.verdict === v).length
  const reading = rows.filter((r) => r.unsettled)
  const lines = [
    `screens ${rows.length} · same ${count('same')} · real ${count('real')} · intended ${count('intended')} · noise ${count('noise')} · skipped ${count('skipped')} · did not open ${failed.length} · still reading ${reading.length} · clusters not compared (not registered on both builds) ${notRegistered.join(', ') || 'none'} · with an element covered by a within rule or a mask ${rows.filter((r) => r.covered).length}`,
    '', '| screen | verdict | pixels | where | why |', '|---|---|---|---|---|',
  ]
  const order: Row['verdict'][] = ['real', 'intended', 'noise', 'skipped']
  for (const v of order) {
    for (const r of rows.filter((x) => x.verdict === v)) {
      lines.push(`| ${r.id} | ${r.verdict} | ${r.pixels} | ${JSON.stringify(r.box)} | ${r.why ? `${r.why}${r.pr ? ` (${r.pr})` : ''}` : ''}${r.unsettled ? ` still reading: ${r.unsettled.join(', ')}` : ''} |`)
    }
  }
  const unmatched = [...emptyCovers].filter(([, set]) => set.size > 0).map(([id, set]) => `${id} (${[...set].join(' | ')})`)
  lines.push('', `Covers that matched no element when pictured: ${unmatched.join(' · ') || 'none'}`, `Did not open: ${failed.join(' · ') || 'none'}`, `Still reading when pictured: ${reading.map((r) => `${r.id} (${r.unsettled!.join(', ')})`).join(' · ') || 'none'}`)
  return lines.join('\n')
}

// The rules of screen-diff-intended.json are for an install with the alpha switches off (see the top of this file).
async function switchesOff(context: BrowserContext): Promise<void> {
  const on: string[] = []
  for (const base of [BASE, BEFORE]) {
    const res = await context.request.get(`${base}/api/v1/cluster/features?cluster=${CLUSTER}`)
    if (!res.ok()) throw new Error(`the features of ${base} could not be read (${res.status()}), so it is not known whether the alpha switches are off`)
    const features = (await res.json()) as { networkPath?: { enabled?: boolean }; timelineDiff?: { enabled?: boolean } }
    if (features.networkPath?.enabled === true) on.push(`${base}: features.networkPath.enabled`)
    if (features.timelineDiff?.enabled === true) on.push(`${base}: features.timelineDiff.enabled`)
  }
  if (on.length > 0) throw new Error(`the screen comparison needs the alpha switches off (${on.join(', ')} is on): with them on the sidebar, /cluster/network-path and Change History differ for a reason no rule here names. Install with features.networkPath.enabled=false and features.timelineDiff.enabled=false`)
}

// The clusters a screen can be opened on in both builds, by id or display name. The console opens the default cluster
// under another name when it is asked for one it does not know, so a missing one is skipped, not compared.
async function registeredOnBoth(context: BrowserContext): Promise<Set<string>> {
  const names: Set<string>[] = []
  for (const base of [BASE, BEFORE]) {
    const res = await context.request.get(`${base}/api/v1/clusters`)
    if (!res.ok()) throw new Error(`the clusters of ${base} could not be read (${res.status()})`)
    const items = ((await res.json()) as { items?: { id?: string; display_name?: string }[] }).items ?? []
    names.push(new Set(items.flatMap((c) => [c.id, c.display_name]).filter((n): n is string => !!n)))
  }
  if (!names.every((n) => n.has(CLUSTER))) throw new Error(`the cluster ${CLUSTER} is not registered on both builds`)
  return new Set([...names[0]].filter((n) => names[1].has(n)))
}

let ready = ''
let node = ''

test('the table has a drawer for every kind the code lists', () => {
  expect(DRAWER_KINDS.filter((k) => !(k in DRAWERS)), 'drawer kinds the table lacks').toEqual([])
})

test.describe('screen comparison — the new build looks as the old one, but for what a PR says', () => {
  test.beforeAll(async () => {
    test.setTimeout(240_000)
    if (!BEFORE || BEFORE === BASE) {
      ready = 'E2E_BEFORE_URL names no other build (scripts/before-stack.sh up <tag>)'
      return
    }
    ready = openCluster()
    if (ready !== '') return
    ;({ node } = await applyFixtures())
  })

  test.afterAll(() => removeFixtures(node))

  test('every screen and drawer in each of the three colour modes both builds have', async ({ browser }: { browser: Browser }) => {
    test.skip(ready !== '', ready)
    test.setTimeout(3_600_000)
    const state = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.auth', 'user.json'), 'utf8')) as {
      cookies: never[]; origins: { localStorage: { name: string; value: string }[] }[]
    }
    const kept = state.origins.flatMap((o) => o.localStorage).filter((kv) => kv.name !== 'kubeast:current-cluster')
    const now = new Date()
    const contexts = new Map<Mode, BrowserContext>()
    for (const mode of MODES) {
      const context = await browser.newContext({ storageState: { cookies: state.cookies, origins: [] }, viewport: VIEWPORT, locale: 'en-US', timezoneId: 'UTC' })
      await context.clock.setFixedTime(now)
      await context.addInitScript(({ kept, mode }) => {
        for (const kv of kept) localStorage.setItem(kv.name, kv.value)
        localStorage.setItem('kubeast.colorMode', mode)
      }, { kept, mode })
      contexts.set(mode, context)
    }
    const tools = await browser.newContext()
    const compare = await tools.newPage()
    const failed: string[] = []
    const pass = async (list: Job[]) => {
      const rows: Row[] = []
      let next = 0
      await Promise.all(Array.from({ length: PAIRS_AT_ONCE }, async () => {
        for (;;) {
          const job = list[next++]
          if (!job) return
          try {
            rows.push(await look(contexts.get(job.mode)!, compare, job))
          } catch (e) {
            failed.push(`${job.id}: ${String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 160)}`)
          }
        }
      }))
      return rows
    }
    try {
      await switchesOff(contexts.get('default')!)
      const registered = await registeredOnBoth(contexts.get('default')!)
      const all = jobs(node, registered).filter((j) => !ONLY || ONLY.test(j.id))
      const first = await pass(all)
      const doubtful = new Set(first.filter((r) => r.verdict === 'real' || r.verdict === 'noise').map((r) => r.id))
      let rows = first
      if (doubtful.size > 0) {
        await new Promise((r) => setTimeout(r, SECOND_LOOK_MS))
        const second = new Map((await pass(all.filter((j) => doubtful.has(j.id)))).map((r) => [r.id, r]))
        rows = first.map((r) => (doubtful.has(r.id) ? (second.get(r.id) ?? r) : r))
      }
      rows = rows.map((r) => {
        const rule = r.verdict === 'real' ? intended(r.id) : null
        return rule ? { ...r, verdict: 'intended' as const, why: rule.why, pr: rule.pr } : r
      })
      const report = table(rows, failed, OTHER_CLUSTERS.filter((c) => !registered.has(c)))
      await test.info().attach('screen-diff.md', { body: report, contentType: 'text/markdown' })
      await test.info().attach('screen-diff.json', { body: JSON.stringify({ rows }, null, 1), contentType: 'application/json' })
      if (OUT) {
        fs.mkdirSync(OUT, { recursive: true })
        fs.writeFileSync(path.join(OUT, 'screen-diff.md'), report)
        fs.writeFileSync(path.join(OUT, 'screen-diff.json'), JSON.stringify({ rows }, null, 1))
      }
      console.log(report.split('\n')[0])
      // a skipped screen was not compared: it is neither in the share nor counted as the same
      const compared = rows.filter((r) => r.verdict !== 'skipped')
      // nearly every screen compared: noise on many would be a comparison that says little
      if (!ONLY) expect(compared.length, 'screens compared').toBeGreaterThan(300)
      if (ONLY) expect(compared.length, 'screens compared').toBeGreaterThan(0)
      expect(rows.filter((r) => r.verdict === 'noise').length / Math.max(compared.length, 1), 'share of screens that move by themselves').toBeLessThan(0.1)
      expect(failed, 'screens and drawers that did not open').toEqual([])
      expect(rows.filter((r) => r.verdict === 'real').map((r) => `${r.id}: ${r.pixels} pixels at ${JSON.stringify(r.box)}`), 'a change a PR means goes in screen-diff-intended.json with a reason and a PR').toEqual([])
    } finally {
      await tools.close()
      for (const context of contexts.values()) await context.close()
    }
  })
})
