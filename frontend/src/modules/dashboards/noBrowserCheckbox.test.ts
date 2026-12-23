import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The gate of the dashboards module (B principle 1): no browser checkbox, radio or select in it. A choice is the
// console's own part (edit/controls.tsx: Toggle, Segmented, FieldSelect), so a grep for the browser's controls finds none.

const here = __dirname
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : []
  })

describe('the dashboards module draws no browser form control for a choice', () => {
  const files = sources(here)
  it('has no type="checkbox" or type="radio" input', () => {
    const found = files.filter((f) => /type=["']?(checkbox|radio)/.test(readFileSync(f, 'utf8')))
    expect(found).toEqual([])
  })
  it('has no <select element', () => {
    const found = files.filter((f) => /<select[\s>]/.test(readFileSync(f, 'utf8')))
    expect(found).toEqual([])
  })
  it('looks at the module\'s screens at all', () => {
    expect(files.length).toBeGreaterThan(50)
  })
})

// The browser draws an open <select> with the operating system's own list, so no screen of the console has one:
// components/CustomDropdown is the choice everywhere.
describe('the console draws no browser <select>', () => {
  const src = join(here, '..', '..')
  const files = sources(src)
  it('has no <select element in any screen', () => {
    expect(files.filter((f) => /<select[\s>]/.test(readFileSync(f, 'utf8')))).toEqual([])
  })
  // the browser's date, time and colour windows are its own too: components/DateTextInput takes a date as typed text
  it('has no input whose window the browser draws', () => {
    expect(files.filter((f) => /type=\{?["'](date|time|datetime-local|month|week|color)["']/.test(readFileSync(f, 'utf8')))).toEqual([])
  })
  it('looks at every part of src', () => {
    for (const part of ['components', 'pages', 'modules']) expect(files.some((f) => f.startsWith(join(src, part)))).toBe(true)
  })
})
