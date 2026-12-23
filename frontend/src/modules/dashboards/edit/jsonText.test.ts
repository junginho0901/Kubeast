import { describe, expect, it } from 'vitest'

import en from '../locales/en.json'
import ko from '../locales/ko.json'
import type { Dashboard } from '../model'
import { blankDashboard } from './draft'
import { jsonDepth, MAX_JSON_BYTES, MAX_JSON_DEPTH, readText, toText } from './jsonText'

// The whole-document JSON edit: the draft written as text and read back loses nothing, and the service's two limits
// (1 MiB, 64 levels) are said before a request is made.

const sample = (): Dashboard => {
  const doc = blankDashboard('*')
  doc.metadata = { ...doc.metadata, id: '7f9c24e8-3a0b-4f4e-9a55-1b7a3c2d9e10', version: 4, tags: ['a', 'b'] }
  doc.spec.panels = {
    cpu: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up', ext: { keep: { deep: [1, 2, { x: null }] } } }] } as never,
  }
  return doc
}

describe('toText and readText', () => {
  it('give the same document back, key order and unknown keys included', () => {
    const doc = sample()
    const read = readText(toText(doc), doc)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.doc).toEqual(doc)
      expect(JSON.stringify(read.doc)).toBe(JSON.stringify(doc))
    }
  })

  it('keeps the draft id and version whatever the text says', () => {
    const doc = sample()
    const edited = JSON.parse(toText(doc))
    edited.metadata.id = 'someone-else'
    edited.metadata.version = 99
    edited.metadata.title = 'Renamed'
    const read = readText(JSON.stringify(edited), doc)
    expect(read.ok && read.doc.metadata).toMatchObject({ id: doc.metadata.id, version: 4, title: 'Renamed' })
  })

  it('adds no id or version to a draft that has none', () => {
    const doc = blankDashboard('*')
    const read = readText(toText(doc), doc)
    expect(read.ok && 'id' in read.doc.metadata).toBe(false)
    expect(read.ok && 'version' in read.doc.metadata).toBe(false)
  })
})

describe('readText refusals', () => {
  const doc = sample()
  const problem = (text: string) => {
    const read = readText(text, doc)
    return read.ok ? '' : read.problems[0].message
  }

  it('says text that is not JSON', () => expect(problem('{"a":')).toMatch(/^is not JSON/))
  it('refuses a list entry that is not an object, which the screen would stop on', () => {
    for (const change of [(d: Record<string, any>) => { d.spec.layout.items = [null] }, (d: Record<string, any>) => { d.spec.layout.rows = [null] }, (d: Record<string, any>) => { d.spec.layout.rows = [{ items: [null] }] }, (d: Record<string, any>) => { d.spec.variables = [null] }, (d: Record<string, any>) => { d.spec.links = ['a'] }]) {
      const broken = JSON.parse(toText(doc))
      change(broken)
      expect(problem(JSON.stringify(broken))).toContain('must be an object')
    }
  })
  it('names the screen\'s words for a refusal, in both languages', () => {
    const read = readText('[]', doc)
    expect(read.ok ? '' : read.problems[0].key).toBe('notObject')
    for (const words of [en, ko]) expect(Object.keys(words.dashboards.edit.json.refuse).sort()).toEqual(['entries', 'grafana', 'layout', 'lists', 'metadata', 'notJson', 'notObject', 'panels', 'tags', 'time', 'tooDeep', 'tooLarge'])
  })
  it('refuses what is not an object', () => {
    expect(problem('[]')).toMatch(/not a JSON object/)
    expect(problem('null')).toMatch(/not a JSON object/)
    expect(problem('"x"')).toMatch(/not a JSON object/)
  })
  it('refuses more than 1 MiB', () => expect(problem(JSON.stringify({ pad: 'x'.repeat(MAX_JSON_BYTES) }))).toBe('is larger than 1 MiB'))
  it('counts the bytes, not the characters', () => expect(problem(JSON.stringify({ pad: '한'.repeat(MAX_JSON_BYTES / 3) }))).toBe('is larger than 1 MiB'))
  it('refuses nesting past 64 levels and takes 64', () => {
    const nest = (n: number) => '['.repeat(n - 1) + '{}' + ']'.repeat(n - 1)
    expect(problem(`{"a":${nest(MAX_JSON_DEPTH)}}`)).toMatch(/64 levels/)
    expect(problem(`${toText(doc).slice(0, -2)},"a":${nest(MAX_JSON_DEPTH - 1)}}`)).toBe('')
  })
  it('refuses a JSON object that is not a dashboard, so the screen never draws from it', () => {
    expect(problem('{}')).toMatch(/metadata/)
    expect(problem('{"metadata":{}}')).toMatch(/metadata/)
    expect(problem(JSON.stringify({ metadata: doc.metadata }))).toMatch(/spec\.time/)
    expect(problem(JSON.stringify({ ...doc, spec: { ...doc.spec, panels: undefined } }))).toMatch(/spec\.panels/)
    expect(problem(JSON.stringify({ ...doc, spec: { ...doc.spec, layout: undefined } }))).toMatch(/spec\.layout/)
    expect(problem(JSON.stringify({ ...doc, spec: { ...doc.spec, layout: { items: 5 } } }))).toMatch(/spec\.layout/)
  })
  it('points a Grafana dashboard to the import', () => {
    expect(problem('{"title":"Nodes","schemaVersion":39,"panels":[],"templating":{"list":[]}}')).toMatch(/Grafana.*Import/)
  })
})

describe('jsonDepth', () => {
  it('counts the document object as the first level', () => {
    expect(jsonDepth({})).toBe(1)
    expect(jsonDepth({ a: [{ b: 1 }] })).toBe(3)
    expect(jsonDepth(5)).toBe(0)
  })
})
