import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { srcSources } from '@/testing/srcFiles'

// The gate of the dashboards module (B principle 1): no browser checkbox, radio or select in it. A choice is the
// console's own part (edit/controls.tsx: Toggle, Segmented, FieldSelect), so a grep for the browser's controls finds none.

const here = __dirname
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : []
  })

// a type written as a string, in braces, or as one side of a choice: type={multi ? 'checkbox' : 'radio'}
const BROWSER_TICK = /type=(?:["']|\{[^}]*["'`])(?:checkbox|radio)["'`]/

describe('the dashboards module draws no browser form control for a choice', () => {
  const files = sources(here)
  it('has no type="checkbox" or type="radio" input', () => {
    const found = files.filter((f) => BROWSER_TICK.test(readFileSync(f, 'utf8')))
    expect(found).toEqual([])
  })
  it('has no <select element', () => {
    const found = files.filter((f) => /<select[\s>]/.test(readFileSync(f, 'utf8')))
    expect(found).toEqual([])
  })
  it('looks at the module\'s screens at all, and knows the control in each way it is written', () => {
    expect(files.length).toBeGreaterThan(50)
    for (const s of ['<input type="checkbox" />', "<input type={'radio'} />", "<input type={multi ? 'checkbox' : 'radio'} />"]) expect(BROWSER_TICK.test(s), s).toBe(true)
    expect(BROWSER_TICK.test('<Checkbox checked={on} />')).toBe(false)
  })
})

// The browser draws an open <select> with the operating system's own list, so no screen of the console has one:
// components/CustomDropdown is the choice everywhere.
describe('the console draws no browser <select>', () => {
  const files = srcSources().filter((f) => f.rel.endsWith('.tsx'))
  it('has no <select element in any screen', () => {
    expect(files.filter((f) => /<select[\s>]/.test(f.text)).map((f) => f.rel)).toEqual([])
  })
  // the browser's date, time and colour windows are its own too: components/DateTextInput takes a date as typed text
  it('has no input whose window the browser draws', () => {
    expect(files.filter((f) => /type=\{?["'](date|time|datetime-local|month|week|color)["']/.test(f.text)).map((f) => f.rel)).toEqual([])
  })
  it('looks at every part of src', () => {
    for (const part of ['components', 'pages', 'modules']) expect(files.some((f) => f.rel.startsWith(`${part}/`))).toBe(true)
  })
})
