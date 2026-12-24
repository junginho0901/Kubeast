import { test, expect, type Page } from '@playwright/test'
import { KINDS, mount, MODES_ALL } from './disabled-fixture'

// In every colour mode a press is seen on each control the console draws, a control that works says so without moving,
// and one that cannot be pressed does not answer a press. With reduced motion nothing shrinks and no circle turns, so a
// press is told by the ground alone and the wait by the still circle. Read as drawn, on the sign-in page: it takes the
// console's whole stylesheet and needs no account (disabled-buttons.spec.ts holds how a disabled control looks).
test.use({ storageState: { cookies: [], origins: [] } })

interface Drawn { ground: string; line: string; scale: string }
const drawn = (page: Page, id: string): Promise<Drawn> => page.locator(`#${id}`).evaluate((el) => {
  const s = getComputedStyle(el)
  const inner = el.querySelector('.seg-content')
  return { ground: `${s.backgroundColor} ${s.backgroundImage} ${s.filter}`, line: `${s.borderTopColor} ${s.boxShadow}`, scale: inner ? getComputedStyle(inner).scale : s.scale }
})
// buttons and ticks; a text field and a select take a click, not a press
const PRESSED = KINDS.map((k, i) => ({ ...k, i })).filter((k) => /^<button|type="(checkbox|radio)"/.test(k.html))

// how `id` looks while the pointer holds it down, and hovered just before
async function press(page: Page, id: string): Promise<{ over: Drawn; down: Drawn }> {
  await page.locator(`#${id}`).scrollIntoViewIfNeeded()
  const box = (await page.locator(`#${id}`).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const over = await drawn(page, id)
  await page.mouse.down()
  const down = await drawn(page, id)
  // let go outside, so nothing is clicked
  await page.mouse.move(1279, 799)
  await page.mouse.up()
  return { over, down }
}

// the animation of each circle by its own rule: mount stops every animation for the reading, so that style goes first
async function circles(page: Page): Promise<string[]> {
  await page.evaluate(() => document.getElementById('fx-still')!.remove())
  return page.locator('[data-circle]').evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName))
}

for (const mode of MODES_ALL) {
  test(`a press is seen on every control, and none on a disabled one (${mode})`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.goto('/login')
    await mount(page, mode)
    const wrong: string[] = []
    for (const kind of PRESSED) {
      const rest = await drawn(page, `fx-${kind.i}-enabled`)
      const { down } = await press(page, `fx-${kind.i}-enabled`)
      if (down.ground === rest.ground && down.line === rest.line && down.scale === rest.scale) wrong.push(`${kind.name}: a press shows nothing (${JSON.stringify(rest)})`)
      if (kind.shrinks && down.ground !== rest.ground) wrong.push(`${kind.name}: a press changes the colour that says its state, ${rest.ground} -> ${down.ground}`)
      const off = await press(page, `fx-${kind.i}-disabled`)
      if (JSON.stringify(off.down) !== JSON.stringify(off.over)) wrong.push(`${kind.name} disabled: answers a press, ${JSON.stringify(off.over)} -> ${JSON.stringify(off.down)}`)
    }
    expect(PRESSED.length).toBeGreaterThan(30)
    expect(wrong).toEqual([])
  })

  test(`a control that works shows a circle on a shaded ground and keeps its size (${mode})`, async ({ page }) => {
    await page.goto('/login')
    await mount(page, mode)
    const busy = KINDS.map((k, i) => ({ ...k, i })).filter((k) => k.busy)
    const read = await page.evaluate((ids) => ids.map((i) => {
      const [on, wait] = ['enabled', 'busy'].map((s) => document.getElementById(`fx-${i}-${s}`)!)
      const circle = wait.querySelector('[data-circle]')!
      const words = wait.querySelector('.btn-content')
      const [a, b, c] = [on.getBoundingClientRect(), wait.getBoundingClientRect(), circle.getBoundingClientRect()]
      return {
        ground: [on, wait].map((el) => `${getComputedStyle(el).backgroundColor} ${getComputedStyle(el).backgroundImage}`),
        grew: [b.width - a.width, b.height - a.height],
        // the circle's middle from the control's
        off: [c.x + c.width / 2 - (b.x + b.width / 2), c.y + c.height / 2 - (b.y + b.height / 2)],
        circleShown: c.width > 8 && Number(getComputedStyle(circle).opacity) === 1 && Number(getComputedStyle(wait).opacity) === 1,
        ink: getComputedStyle(circle).color,
        wordsShown: words ? getComputedStyle(words).opacity !== '0' : false,
        // the words stay in the tree: they are the control's name
        name: (wait.getAttribute('aria-label') ?? wait.textContent ?? '').trim(),
      }
    }), busy.map((k) => k.i))
    const wrong = read.flatMap((r, n) => {
      const at = busy[n].name
      return [
        !busy[n].bare && r.ground[0] === r.ground[1] && `${at}: the ground is the one at rest (${r.ground[0]})`,
        r.grew.some((d) => Math.abs(d) > 0.6) && `${at}: ${r.grew[0]} wider and ${r.grew[1]} taller than at rest`,
        r.off.some((d) => Math.abs(d) > 1) && `${at}: the circle is ${r.off.join(', ')} px off the middle`,
        !r.circleShown && `${at}: no circle`,
        /rgba\([^)]*, 0\)|transparent/.test(r.ink) && `${at}: the circle has no ink`,
        r.wordsShown && `${at}: the words show through the circle`,
        !r.name && `${at}: no name while it works`,
      ].filter((x): x is string => !!x)
    })
    expect(busy.length).toBeGreaterThan(12)
    expect(wrong).toEqual([])
  })
}

test.describe('with reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })

  test('a press is told by the ground, nothing shrinks and no circle turns', async ({ page }) => {
    test.setTimeout(90_000)
    await page.goto('/login')
    await mount(page, 'default')
    const wrong: string[] = []
    for (const kind of PRESSED) {
      const rest = await drawn(page, `fx-${kind.i}-enabled`)
      const { down } = await press(page, `fx-${kind.i}-enabled`)
      if (down.scale !== 'none') wrong.push(`${kind.name}: shrinks to ${down.scale}`)
      // a tab and a switch are read by the state the press sets
      if (!kind.shrinks && down.ground === rest.ground && down.line === rest.line) wrong.push(`${kind.name}: a press shows nothing (${JSON.stringify(rest)})`)
    }
    expect(wrong).toEqual([])
    expect((await circles(page)).filter((n) => n !== 'none'), 'circles that turn').toEqual([])
  })
})

test('without reduced motion the circle turns', async ({ page }) => {
  await page.goto('/login')
  await mount(page, 'default')
  const names = await circles(page)
  expect(names.length).toBeGreaterThan(12)
  expect(names.filter((n) => n === 'none')).toEqual([])
})
