import type { Page } from '@playwright/test'

// One of each kind of control the console draws, for the state checks (disabled-buttons.spec.ts, control-states.spec.ts).
// X is where the state's attribute goes. `group` wraps the control as the console does (a segment inside its track …).
// `busy` is what a loading one holds, as its part writes it (frontend/src/components/ui/busy.tsx): the words kept in
// place under a circle, or the circle alone. `shrinks`: its colour says its state, so a press only shrinks it.
// `bare`: it has no ground of its own, and while it works only the circle shows.
const ICON = '<svg viewBox="0 0 8 8" width="14" height="14"><path d="M0 0h8v8z" fill="currentColor"/></svg>'
const CIRCLE = '<svg data-circle class="animate-spin motion-reduce:animate-none shrink-0 h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M21 12a9 9 0 1 1-6.2-8.6"/></svg>'
const WORDS = 'words'
export const KINDS: { name: string; html: string; group?: string; aria?: false; busy?: typeof WORDS | 'circle'; shrinks?: true; bare?: true }[] = [
  { name: 'btn-primary', html: '<button class="btn btn-primary" X>Save</button>', busy: WORDS },
  { name: 'btn-secondary', html: '<button class="btn btn-secondary" X>Save</button>', busy: WORDS },
  { name: 'btn-danger', html: '<button class="btn btn-danger" X>Delete</button>', busy: WORDS },
  { name: 'btn-weak-danger', html: '<button class="btn btn-weak-danger" X>Delete</button>', busy: WORDS },
  { name: 'btn-ghost', html: '<button class="btn btn-ghost" X>More</button>', busy: WORDS },
  { name: 'btn-neutral', html: '<button class="btn btn-neutral" X>Confirm</button>', busy: WORDS },
  // the two buttons of the sign-up approval window (AdminUsers): they must pale alike
  { name: 'approve Member', html: '<button class="btn btn-primary btn-small" X>Approve as Member</button>' },
  { name: 'approve Admin', html: '<button class="btn btn-secondary btn-small" X>Approve as Admin</button>' },
  { name: 'btn-small', html: '<button class="btn btn-secondary btn-small" X>Save</button>', busy: WORDS },
  { name: 'seed-secondary', html: '<button class="btn btn-primary seed-secondary" X>Refresh</button>' },
  { name: 'footer primary', html: '<button class="btn-primary rounded-lg px-4 py-2 text-sm" X>Save</button>' },
  { name: 'footer secondary', html: '<button class="btn-secondary rounded-lg px-4 py-2 text-sm hit-area-40" X>Cancel</button>' },
  { name: 'footer danger', html: '<button class="btn-danger rounded-lg px-4 py-2 text-sm" X>Delete</button>' },
  { name: 'header button', html: '<button class="rounded-lg border border-stroke-neutral-weak bg-bg-layer-default px-3 py-2 text-sm text-fg-neutral" X>Refresh</button>' },
  { name: 'primary fill', html: '<button class="rounded-lg bg-bg-brand-solid px-3 py-2 text-sm text-white" X>Apply</button>' },
  { name: 'btn-row', html: '<button class="btn-row" X>Edit</button>', busy: WORDS },
  { name: 'btn-row-danger', html: '<button class="btn-row-danger" X>Delete</button>', busy: WORDS },
  { name: 'pager (btn-row btn-field)', html: '<button class="btn-row btn-field px-3 disabled:cursor-not-allowed" X>Prev</button>' },
  { name: 'link-button', html: '<button class="link-button" X>Open</button>', busy: WORDS, bare: true },
  { name: 'btn-icon', html: `<button class="btn-icon" aria-label="Copy" X>${ICON}</button>`, busy: 'circle' },
  { name: 'segment', group: 'seg', html: '<button X>Nodes</button>' },
  { name: 'segment part', group: 'seg', html: '<button aria-pressed="false" X><span class="seg-content">Nodes</span></button>' },
  { name: 'tab', group: 'tabs', html: '<button X>Nodes</button>', shrinks: true },
  { name: 'chip', html: '<button class="chip" X>Running</button>', busy: WORDS },
  { name: 'chip on', html: '<button class="chip" aria-pressed="true" X>Running</button>', busy: WORDS },
  { name: 'reaction', html: `<button class="btn-row reaction-button reaction-positive" aria-pressed="true" X>${ICON}Helpful</button>`, busy: WORDS },
  { name: 'floating brand', html: `<button class="floating-button floating-button-brand" aria-label="AI" X>${ICON}</button>`, busy: WORDS },
  { name: 'floating layer', html: `<button class="floating-button floating-button-layer" aria-label="Latest" X>${ICON}</button>`, busy: WORDS },
  { name: 'floating solid', html: `<button class="floating-button floating-button-solid floating-button-extended" X>${ICON}Save</button>`, busy: WORDS },
  { name: 'seed-chip', html: '<button class="seed-chip" X>Running</button>' },
  { name: 'tile', html: '<button class="tile" X>Gauge</button>' },
  { name: 'choice-card', html: '<button class="choice-card" X>Gauge</button>' },
  { name: 'menu-item', html: '<button class="menu-item" X>Copy</button>' },
  { name: 'list-row', html: '<button class="list-row" X>Row</button>' },
  { name: 'picker field', html: '<button class="field" X>All namespaces</button>' },
  { name: 'select field', html: '<select class="field" X><option>10</option></select>', aria: false },
  { name: 'text field', html: '<input class="field" value="text" X>', aria: false },
  { name: 'switch off', html: '<button role="switch" aria-checked="false" class="switch" X><span></span></button>', shrinks: true },
  { name: 'switch on', html: '<button role="switch" aria-checked="true" class="switch" X><span></span></button>', shrinks: true },
  { name: 'checkbox', html: '<input type="checkbox" X>', aria: false },
  { name: 'checkbox on', html: '<input type="checkbox" checked X>', aria: false },
  { name: 'radio on', html: '<input type="radio" checked X>', aria: false },
]
export const STATES = ['enabled', 'disabled', 'aria-disabled'] as const
// the same control while it works: aria-busy, and what `busy` says inside
const busyHtml = (k: (typeof KINDS)[number]) => k.html.replace(' X', ' aria-busy="true"')
  .replace(/(<button[^>]*>)(.*)(<\/button>)$/, (_all, open: string, inside: string, close: string) => open
    + (k.busy === 'circle' ? CIRCLE : `<span class="btn-content">${inside}</span><span class="btn-busy" aria-hidden="true">${CIRCLE}</span>`) + close)
export const MODES_ALL = ['default', 'dark', 'light', 'hc', 'carrot', 'carrot-dark', 'green', 'green-dark'] as const

export interface Look { color: string; background: string; border: string; shadow: string; opacity: string }

export async function mount(page: Page, mode: string) {
  await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
  await page.reload()
  await page.getByTestId('brand-logo').first().waitFor()
  const still = await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important }' })
  await still.evaluate((el) => { (el as Element).id = 'fx-still' })
  await page.evaluate(({ kinds, states }) => {
    // the sign-in page behind is not looked at, and its moving picture slows every step
    document.getElementById('root')!.style.display = 'none'
    const box = document.body.appendChild(document.createElement('div'))
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:auto;padding:8px;background:var(--color-slate-900)'
    kinds.forEach((k, i) => {
      const row = box.appendChild(document.createElement('div'))
      row.style.cssText = 'display:flex;gap:12px;margin-bottom:4px'
      for (const s of states) {
        if (s === 'aria-disabled' && k.aria === false) continue
        const cell = row.appendChild(document.createElement('div'))
        if (k.group) cell.className = k.group
        cell.innerHTML = k.html.replace(' X', s === 'enabled' ? '' : s === 'disabled' ? ' disabled' : ' aria-disabled="true"')
        cell.firstElementChild!.id = `fx-${i}-${s}`
      }
      if (k.busyHtml) {
        const cell = row.appendChild(document.createElement('div'))
        cell.innerHTML = k.busyHtml
        cell.firstElementChild!.id = `fx-${i}-busy`
      }
    })
  }, { kinds: KINDS.map((k) => ({ ...k, busyHtml: k.busy && busyHtml(k) })), states: STATES })
  await page.mouse.move(1279, 799)
}

// every control as it is drawn with the pointer away, by id, in one read
export const lookAll = (page: Page): Promise<Record<string, Look>> => page.locator('[id^="fx-"]').evaluateAll((els) => Object.fromEntries(els.map((el) => {
  const s = getComputedStyle(el)
  return [el.id, { color: s.color, background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopColor}`, shadow: s.boxShadow, opacity: s.opacity }]
})))

// what a reader sees of a control: its words or mark, ground, line and strength (a switch: its track)
export const look = (page: Page, id: string): Promise<Look> => page.locator(`#${id}`).evaluate((el) => {
  const s = getComputedStyle(el)
  return { color: s.color, background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopColor}`, shadow: s.boxShadow, opacity: s.opacity }
})
