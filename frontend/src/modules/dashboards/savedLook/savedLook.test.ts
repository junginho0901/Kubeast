import './mocks'

import { readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

import { KIND_OPTIONS } from '../edit/panel/optionSpecs'
import { OPTION_DEFS } from '../edit/panel/optionTable'
import { OVERRIDE_KEYS } from '../edit/overrides'
import { PANEL_BODIES } from '../panels/bodies'
import { compareSets, DIR, documents } from './compare'
import { addDocuments, type KeptDoc } from './look'

it('keeps one baseline file for each set of documents', () => {
  expect(readdirSync(DIR).filter((f) => f.endsWith('.txt')).sort()).toEqual([...Object.keys(documents), 'frame'].map((k) => `${k}.txt`).sort())
})

it('keeps a document for every kind of panel and every option the editor writes', () => {
  const named = (kind: string, id: string) => (documents[kind] ?? []).some((d) => d.name.startsWith(`${id}=`) || d.name === `without ${id}`)
  const missing = [
    ...Object.keys(PANEL_BODIES).filter((kind) => !documents[kind]),
    ...OPTION_DEFS.flatMap((def) => def.kinds.filter((kind) => !named(kind, def.id)).map((kind) => `${kind}: ${def.id}`)),
    ...Object.entries(KIND_OPTIONS).flatMap(([kind, specs]) => (specs ?? []).filter((s) => !named(kind, s.id)).map((s) => `${kind}: ${s.id}`)),
    ...OVERRIDE_KEYS.filter((key) => !documents.timeseries.some((d) => d.name === `override ${key}`)),
  ]
  expect(missing).toEqual([])
})

it('adds new documents and refuses to change a kept one', () => {
  const kept: Record<string, KeptDoc[]> = { text: [{ name: 'full', panel: { kind: 'text', options: { content: 'a' } } }] }
  const full = { name: 'full', panel: { kind: 'text', options: { content: 'a' } } }
  const added = addDocuments(kept, { text: [full, { name: 'new', panel: { kind: 'text', options: { content: 'b' } }, against: 'full' }] })
  expect(added.text).toEqual([...kept.text, { name: 'new', against: 'full', changes: [[['options', 'content'], 'b']] }])
  expect(() => addDocuments(kept, { text: [{ name: 'full', panel: { kind: 'text', options: { content: 'b' } } }] })).toThrow('is not changed')
  expect(() => addDocuments(kept, { text: [{ ...full, draw: { data: 'nulls' } }] })).toThrow('is not changed')
})

compareSets(0)
