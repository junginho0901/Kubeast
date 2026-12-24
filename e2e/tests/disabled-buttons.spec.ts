import { test, expect } from '@playwright/test'
import { KINDS, look, lookAll, mount, MODES_ALL, STATES } from './disabled-fixture'

// A control that cannot be pressed looks different from one that can, in every colour mode, does not answer the
// pointer, and keeps its size of line. It is read as drawn, so a rule that loses to a more specific one fails here.
// The controls are put on the sign-in page: it takes the console's whole stylesheet and needs no account.
test.use({ storageState: { cookies: [], origins: [] } })

const edge = (l: { border: string; shadow: string }) => [l.border.split(' ')[0], /inset/.test(l.shadow)]
// the line as drawn, its colour and width: the border where it shows, else the inset shadow
const line = (l: { border: string; shadow: string }) => {
  const [width, ...colour] = l.border.split(' ')
  if (width !== '0px' && !/rgba\(0, 0, 0, 0\)|transparent/.test(colour.join(' '))) return `${colour.join(' ')} ${width}`
  const inset = /^((?:rgba?|color|oklab|oklch)\([^)]*\)) 0px 0px 0px (\S+) inset/.exec(l.shadow)
  return inset ? `${inset[1]} ${inset[2]}` : l.shadow
}
// High contrast: these drop their ring or red line when disabled and take the neutral button's
const TONED = ['btn-primary', 'btn-danger', 'btn-weak-danger', 'approve Member', 'seed-secondary', 'footer primary', 'footer danger', 'primary fill', 'btn-row-danger']

for (const mode of MODES_ALL) {
  test(`disabled controls are told apart (${mode})`, async ({ page }) => {
    await page.goto('/login')
    await mount(page, mode)
    const wrong: string[] = []
    const drawn = await lookAll(page)
    const neutral = line(drawn[`fx-${KINDS.findIndex((k) => k.name === 'btn-secondary')}-disabled`])
    // High contrast: the grey line of a disabled button is not the one of a button that can be pressed
    if (mode === 'hc') expect(neutral).not.toBe(line(drawn[`fx-${KINDS.findIndex((k) => k.name === 'btn-secondary')}-enabled`]))
    for (const [i, kind] of KINDS.entries()) {
      const on = drawn[`fx-${i}-enabled`]
      for (const state of STATES.slice(1)) {
        if (state === 'aria-disabled' && kind.aria === false) continue
        const off = drawn[`fx-${i}-${state}`]
        // a checkbox or radio draws no words: its state is in its ground and its line, so those have to change
        if (/type="(checkbox|radio)"/.test(kind.html)) {
          if (off.background === on.background && off.border === on.border && off.opacity === on.opacity) wrong.push(`${kind.name} ${state}: looks enabled (${off.background}, ${off.border})`)
        } else if (off.color === on.color && off.opacity === on.opacity) wrong.push(`${kind.name} ${state}: looks enabled (${off.color})`)
        await page.locator(`#fx-${i}-${state}`).hover({ force: true })
        const over = await look(page, `fx-${i}-${state}`)
        if (JSON.stringify(over) !== JSON.stringify(off)) wrong.push(`${kind.name} ${state}: changes under the pointer ${JSON.stringify(off)} -> ${JSON.stringify(over)}`)
        if (mode === 'hc' && TONED.includes(kind.name)) {
          if (line(off) !== neutral) wrong.push(`${kind.name} ${state}: line ${line(off)}, a disabled neutral button has ${neutral}`)
        } else if (mode === 'hc' && JSON.stringify(edge(off)) !== JSON.stringify(edge(on))) wrong.push(`${kind.name} ${state}: line ${off.border} / ${off.shadow}, enabled ${on.border} / ${on.shadow}`)
      }
    }
    const [member, admin] = ['approve Member', 'approve Admin'].map((n) => drawn[`fx-${KINDS.findIndex((k) => k.name === n)}-disabled`])
    expect([admin.color, admin.background, admin.opacity]).toEqual([member.color, member.background, member.opacity])
    expect(wrong).toEqual([])
  })
}
