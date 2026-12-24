import { describe, expect, it } from 'vitest'
import { tagsOf } from '@/testing/sourceTags'

// A button that opens a list under it (a namespace picker, a container or shell choice, CustomDropdown) said only its
// name and "button": a screen reader heard nothing when Enter opened the list or when it closed (WCAG 4.1.2, APG
// Disclosure). Each such button turns its arrow while the list is open, so the state its arrow draws is the one its
// aria-expanded says, from the same value.

const sources = import.meta.glob(['/src/**/*.tsx', '!/src/**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
// the turn as one of a class string's choices or the whole of it, half round (a list) or a quarter (a fold)
const TURNED_ARROW = /[{(]\s*([A-Za-z_][\w.]*)\s*\?\s*(['"`])(?:(?!\2).)*\brotate-(?:180|90)\b/g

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
    // the parts' own (Select, FieldButton) and the screens that still draw one
    expect(arrows).toBeGreaterThanOrEqual(2)
  })

  it('a FieldButton is told whether what it opens is open, or it always says closed', () => {
    const untold = Object.entries(sources).flatMap(([path, source]) => tagsOf(source, ['FieldButton']).filter((b) => !/\sopen(?:=|\s|\/)/.test(b.open)).map((b) => `${path}:${b.line}`))
    expect(untold).toEqual([])
    expect(sources['/src/components/ui/FieldButton.tsx']).toContain('aria-expanded={open}')
  })

  it('knows an arrow written in a template, in a choice of its own and a quarter turn', () => {
    const found = (src: string) => [...src.matchAll(TURNED_ARROW)].map((m) => m[1])
    expect(found("className={`w-4 ${open ? 'rotate-180' : ''}`}")).toEqual(['open'])
    expect(found("className={isOpen ? 'h-4 rotate-180' : 'h-4'}")).toEqual(['isOpen'])
    expect(found("className={`h-4 ${row.open ? 'rotate-90' : ''}`}")).toEqual(['row.open'])
  })
})
