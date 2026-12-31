import './mocks'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, it, vi } from 'vitest'

import { initStrings } from './render'
import { addDocuments, documentsText, textOf, unkeep, type KeptDoc } from './look'
import { allDocuments } from './documents'

// Writes baseline/ again, only when asked (see compare.ts). Skipped in every other run. KUBEAST_WRITE_SAVED_LOOK=1
// writes the looks of the kept documents; KUBEAST_ADD_SAVED_LOOK=1 first adds the documents that are new by name.

const DIR = 'src/modules/dashboards/savedLook/baseline'
const adding = process.env.KUBEAST_ADD_SAVED_LOOK === '1'

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 1, 0, 0))
  await initStrings()
}, 60_000)

describe.skipIf(!adding && process.env.KUBEAST_WRITE_SAVED_LOOK !== '1')('writing the saved look', () => {
  it('writes the looks of the documents', async () => {
    mkdirSync(DIR, { recursive: true })
    const file = join(DIR, 'documents.json')
    let kept = (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}) as Record<string, KeptDoc[]>
    if (adding) {
      const fulls = Object.fromEntries(Object.entries(kept).flatMap(([name, docs]) => unkeep(docs).filter((d) => d.name === 'full').map((d) => [name, d.panel])))
      kept = addDocuments(kept, allDocuments(fulls))
      writeFileSync(file, documentsText(kept))
    }
    const unchanged: string[] = []
    for (const [name, docs] of Object.entries(kept)) {
      const drawn = await textOf(unkeep(docs))
      writeFileSync(join(DIR, `${name}.txt`), drawn.text)
      if (drawn.unchanged.length > 0) unchanged.push(`${JSON.stringify(name)}: [\n${drawn.unchanged.map((n) => JSON.stringify(n)).join(',\n')}\n]`)
    }
    writeFileSync(join(DIR, 'unchanged.json'), `{\n${unchanged.join(',\n')}\n}\n`)
  }, 600_000)
})
