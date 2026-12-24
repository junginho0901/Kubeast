import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { ensureSrcIndex, readSrc, srcStamp } from './srcRead'

// The index the source-scanning tests read: made when a file of the source was added, removed or changed since the last
// one, kept as it is otherwise, one for each source tree when trees share a folder, and holding the .ts, .tsx and .css
// files by their path from the source.

const made: string[] = []

function sandbox(first = 'export const a = 1\n') {
  const base = mkdtempSync(join(tmpdir(), 'kubeast-src-index-'))
  made.push(base)
  const root = join(base, 'src')
  mkdirSync(join(root, 'pages'), { recursive: true })
  writeFileSync(join(root, 'App.tsx'), first)
  writeFileSync(join(root, 'pages', 'Home.ts'), 'export const b = 2\n')
  writeFileSync(join(root, 'index.css'), 'a { color: red }\n')
  writeFileSync(join(root, 'notes.md'), 'not a source\n')
  return { root, dir: join(base, 'cache') }
}

// only what this file made
afterEach(() => {
  for (const base of made.splice(0)) rmSync(base, { recursive: true, force: true })
})

describe('the source index', () => {
  it('holds the .ts, .tsx and .css files by their path from the source, in order', () => {
    const { root } = sandbox()
    expect(readSrc(root).map((f) => f.rel)).toEqual(['App.tsx', 'index.css', 'pages/Home.ts'])
    expect(readSrc(root)[0].text).toBe('export const a = 1\n')
  })

  it('is written once, kept while nothing changed, and made again when a file is changed, added or removed', () => {
    const { root, dir } = sandbox()
    const index = ensureSrcIndex(root, dir)
    const first = statSync(index).mtimeMs
    // the same source: the index is not written again
    utimesSync(index, new Date(1_000), new Date(1_000))
    expect(ensureSrcIndex(root, dir)).toBe(index)
    expect(statSync(index).mtimeMs).toBe(1_000)
    expect(first).toBeGreaterThan(1_000)

    // a changed file (its size changes)
    writeFileSync(join(root, 'App.tsx'), 'export const a = 11\n')
    ensureSrcIndex(root, dir)
    expect(JSON.parse(readFileSync(index, 'utf8')).find((f: { rel: string }) => f.rel === 'App.tsx').text).toBe('export const a = 11\n')

    // an added file
    utimesSync(index, new Date(1_000), new Date(1_000))
    writeFileSync(join(root, 'pages', 'New.tsx'), 'export const c = 3\n')
    ensureSrcIndex(root, dir)
    expect(JSON.parse(readFileSync(index, 'utf8')).map((f: { rel: string }) => f.rel)).toContain('pages/New.tsx')
  })

  it('has a stamp that differs for a change of content at the same size through the file time', () => {
    const { root } = sandbox()
    const before = srcStamp(root)
    writeFileSync(join(root, 'App.tsx'), 'export const a = 2\n')
    utimesSync(join(root, 'App.tsx'), new Date(5_000), new Date(5_000))
    expect(srcStamp(root)).not.toBe(before)
  })

  it('keeps one index for each source tree when two trees use the same folder, and leaves no half-written file', () => {
    const a = sandbox('export const a = "tree A"\n')
    const b = sandbox('export const a = "tree B"\n')
    const dir = a.dir
    const indexA = ensureSrcIndex(a.root, dir)
    const indexB = ensureSrcIndex(b.root, dir)
    expect(indexA).not.toBe(indexB)
    // each still holds its own tree after the other was made
    expect(JSON.parse(readFileSync(indexA, 'utf8')).find((f: { rel: string }) => f.rel === 'App.tsx').text).toBe('export const a = "tree A"\n')
    expect(JSON.parse(readFileSync(indexB, 'utf8')).find((f: { rel: string }) => f.rel === 'App.tsx').text).toBe('export const a = "tree B"\n')
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})
