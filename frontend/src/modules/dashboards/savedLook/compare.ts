// The comparing of kept looks, shared by the comparing test files: each draws its part of the sets of documents. It only
// reads. After a change of a look that is meant, write the baseline again and read its diff:
//   KUBEAST_WRITE_SAVED_LOOK=1 npx vitest run src/modules/dashboards/savedLook/savedLookWrite.test.ts
// That writes the looks only; documents.json is read. Documents new by name are added with KUBEAST_ADD_SAVED_LOOK=1
// in its place.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { initStrings } from './render'
import { textOf, unkeep, type KeptDoc } from './look'

export const DIR = 'src/modules/dashboards/savedLook/baseline'
export const documents = JSON.parse(readFileSync(join(DIR, 'documents.json'), 'utf8')) as Record<string, KeptDoc[]>

/** The part a set is drawn in: the long ones apart, the rest in turn. */
const partOf = (name: string, i: number) => (name === 'timeseries' || name.startsWith('stored-') ? 0 : 1 + (i % 2))

export function compareSets(part: number): void {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 0, 15, 1, 0, 0))
    await initStrings()
  }, 60_000)

  describe('the saved look', () => {
    it.each(Object.keys(documents).filter((name, i) => partOf(name, i) === part))('%s', async (name) => {
      const want = readFileSync(join(DIR, `${name}.txt`), 'utf8').split('\n')
      const drawn = await textOf(unkeep(documents[name]))
      const got = drawn.text.split('\n')
      let at = 0
      while (at < want.length && want[at] === got[at]) at++
      if (at !== want.length || at !== got.length) {
        const doc = got.slice(0, at + 1).reverse().find((l) => l.startsWith('### ')) ?? ''
        expect.fail(`${name}: the look changed at line ${at + 1}, in "${doc}"\nkept:  ${want.slice(at, at + 3).join('\n       ')}\ndrawn: ${got.slice(at, at + 3).join('\n       ')}`)
      }
      // a variant that draws what its base draws shows nothing of what it writes: each one is listed
      const listed = JSON.parse(readFileSync(join(DIR, 'unchanged.json'), 'utf8')) as Record<string, string[]>
      expect(drawn.unchanged, `${name}: the variants that draw what their base draws`).toEqual(listed[name] ?? [])
    }, 120_000)
  })
}
