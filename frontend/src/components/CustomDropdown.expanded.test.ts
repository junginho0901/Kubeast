import { describe, expect, it } from 'vitest'

// A button that opens a list under it (a namespace picker, a container or shell choice, CustomDropdown) said only its
// name and "button": a screen reader heard nothing when Enter opened the list or when it closed (WCAG 4.1.2, APG
// Disclosure). Each such button turns its arrow while the list is open, so the state its arrow draws is the one its
// aria-expanded says, from the same value.

const sources = import.meta.glob(['/src/**/*.tsx', '!/src/**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const TURNED_ARROW = /\$\{\s*([A-Za-z_][\w.]*)\s*\?\s*'rotate-180'/g

describe('a button that opens a list says whether it is open', () => {
  it('every arrow turned by an open state has a button whose aria-expanded is that state', () => {
    const unsaid: string[] = []
    let arrows = 0
    for (const [path, source] of Object.entries(sources)) {
      for (const m of source.matchAll(TURNED_ARROW)) {
        arrows += 1
        if (!source.includes(`aria-expanded={${m[1]}}`)) unsaid.push(`${path}: ${m[1]}`)
      }
    }
    expect(unsaid).toEqual([])
    // the one shared namespace picker (NamespacePicker took the place of a picker in each list's filters), the drawer's and
    // Cluster View's container and shell choices, CustomDropdown
    expect(arrows).toBeGreaterThanOrEqual(18)
  })
})
