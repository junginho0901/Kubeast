// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { VALUE_KINDS } from './valueKinds'

// A panel body that draws a value menu is wrapped in WithValueLinks and is drawn only where the dashboard gave it its
// environment, so the kinds of those bodies must all be in VALUE_KINDS. The kinds come from bodies.ts, the files from the
// panels folder, and a body reached through another one (a gate in front of a body) counts for that body's kind.

const dir = __dirname
const read = (file: string) => readFileSync(join(dir, file), 'utf8')

/** every kind of bodies.ts with the file of the component it names */
function bodyFiles(): Array<{ kind: string; file: string }> {
  const text = read('bodies.ts')
  const files = new Map<string, string>()
  for (const m of text.matchAll(/^import (\w+) from '\.\/(\w+)'$/gm)) files.set(m[1], `${m[2]}.tsx`)
  const out: Array<{ kind: string; file: string }> = []
  for (const m of text.matchAll(/^\s+'?([\w-]+)'?: (\w+),$/gm)) {
    const file = files.get(m[2])
    if (file) out.push({ kind: m[1], file })
  }
  return out
}

/** the panel files that wrap a body in WithValueLinks */
function linkedFiles(): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.tsx') && f !== 'WithValueLinks.tsx' && /<WithValueLinks[\s>]/.test(read(f)))
}

/** the kinds that draw through that file: the file's own, and those whose body renders it */
function kindsOf(file: string): string[] {
  const base = file.replace(/\.tsx$/, '')
  return bodyFiles()
    .filter((b) => b.file === file || new RegExp(`from '\\./${base}'`).test(read(b.file)))
    .map((b) => b.kind)
}

describe('the kinds that draw a value menu', () => {
  it('finds the bodies and the wrapped files it holds the list to', () => {
    expect(bodyFiles().length).toBeGreaterThan(20)
    expect(linkedFiles().length).toBeGreaterThanOrEqual(12)
    for (const f of linkedFiles()) expect(kindsOf(f), f).not.toEqual([])
  })

  it('has every kind whose body is wrapped in WithValueLinks', () => {
    const wanted = new Set(linkedFiles().flatMap(kindsOf))
    for (const kind of wanted) expect(VALUE_KINDS, kind).toContain(kind)
  })

  it('has no kind that has no body of its own', () => {
    const known = new Set(bodyFiles().map((b) => b.kind))
    for (const kind of VALUE_KINDS) expect(known.has(kind), kind).toBe(true)
  })

  it('fails when one kind is left out', () => {
    const wanted = new Set(linkedFiles().flatMap(kindsOf))
    for (const left of wanted) {
      const without = VALUE_KINDS.filter((k) => k !== left)
      expect([...wanted].every((k) => without.includes(k)), left).toBe(false)
    }
  })
})
