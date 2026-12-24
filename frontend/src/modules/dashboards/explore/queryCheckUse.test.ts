import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { applyActions, type EditorDraft } from '../ai/assist'
import { panelForm } from '../edit/draft'
import type { PanelResult } from '../panels/common'
import { checkQuery, loadParser } from './queryCheck'
import { itemsAt } from './queryLanguages'
import { resultIsEmpty } from './resultEmpty'
import { traceqlItems, traceqlPlaceAt } from './traceqlCompletion'

const labels = (text: string, force = false) => traceqlItems(text, text.length, force).map((i) => i.label)

describe('TraceQL completion', () => {
  it('offers the intrinsics and the scopes in the braces', () => {
    expect(labels('{ ', true)).toEqual(expect.arrayContaining(['duration', 'status', 'span.', 'resource.']))
    expect(labels('{ sta')).toEqual(['status'])
    expect(labels('{ span:child')).toEqual(['span:childCount'])
    expect(labels('{ ')).not.toContain('childCount')
    expect(labels('{ span.http.st')).toEqual(['span.http.status_code'])
  })

  it('offers the operators after a name and the values of status, kind and duration', () => {
    expect(labels('{ status ', true)).toEqual(['=', '!=', '>', '>=', '<', '<=', '=~', '!~'])
    expect(labels('{ status = ', true)).toEqual(['error', 'ok', 'unset'])
    expect(labels('{ span:kind = ')).toContain('server')
    expect(labels('{ span:status = ')).toEqual(['error', 'ok', 'unset'])
    expect(labels('{ duration > ', true)).toContain('1s')
  })

  it('offers what follows a pipe and nothing inside a string', () => {
    expect(labels('{ } | co')).toEqual(['count()', 'count_over_time()'])
    expect(traceqlPlaceAt('{ name "ab', 10)).toBeNull()
    expect(traceqlPlaceAt('{ name = "a\\"b', 14)).toBeNull()
    // a value begun in a quote after an operator is the place for the store's values
    expect(traceqlPlaceAt('{ name = "ab', 12)).toMatchObject({ kind: 'value', prefix: 'ab', attribute: 'name', from: 9 })
  })

  it('does not open a list on a bare caret that no key asked for', () => {
    expect(labels('')).toEqual([])
  })

  it('is what the box asks for the Tempo store, with no read of the store', async () => {
    const source = { suggest: () => { throw new Error('the store must not be asked') } } as never
    const got = await itemsAt({ store: 'tempo', text: '{ sta', offset: 5, source, force: false })
    expect(got?.items[0]).toMatchObject({ label: 'status', from: 2, to: 5 })
  })
})

describe('what TraceQL completion offers', () => {
  it('parses: every intrinsic and attribute word is a valid name in a condition', async () => {
    const all = traceqlItems('{ ', 2, true).map((i) => i.label).filter((l) => !l.endsWith('.'))
    expect(all.length).toBeGreaterThan(20)
    const p = await loadParser('traceql')
    for (const l of all) expect(checkQuery(`{ ${l} = 1 }`, p, 'traceql'), l).toEqual([])
    for (const s of ['span.', 'resource.', 'event.', 'link.', 'instrumentation.']) expect(labels('{ ', true)).toContain(s)
  })

  it('has values that parse after their field', async () => {
    const p = await loadParser('traceql')
    for (const [field, from] of [['span:status', '{ span:status = '], ['span:kind', '{ span:kind = ']] as const) {
      for (const v of labels(from, true)) expect(checkQuery(`{ ${field} = ${v} }`, p, 'traceql'), `${field} ${v}`).toEqual([])
    }
  })
})

describe('where the check is wired', () => {
  const read = (f: string) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')
  it('holds no parser package in the first screen: only import() and type imports', () => {
    for (const f of ['queryCheck.ts', 'queryLanguages.ts', 'QueryEditor.tsx', 'SyntaxOfEmpty.tsx', 'traceqlCompletion.ts']) {
      for (const line of read(f).split('\n').filter((l) => /from '(@prometheus-io|@grafana\/lezer|@lezer)/.test(l))) expect(line, `${f}: ${line}`).toMatch(/^import type /)
    }
  })

  it('registers the providers once per language, never in the box, and adds no editor-wide key', () => {
    const box = read('QueryEditor.tsx')
    expect(box).not.toContain('registerSignatureHelpProvider')
    expect(box).not.toContain('registerCompletionItemProvider')
    expect(box).not.toContain('addCommand(')
  })
})

describe('the AI refusal line', () => {
  it('is worded in en and ko', () => {
    for (const f of ['en', 'ko']) {
      const d = JSON.parse(readFileSync(new URL(`../locales/${f}.json`, import.meta.url), 'utf8')) as { dashboards: { ai: Record<string, string> } }
      expect(d.dashboards.ai.syntaxRefused).toContain('{{problem}}')
    }
  })
})

describe('an empty result', () => {
  const result = (over: Partial<PanelResult>): PanelResult => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...over })
  it('is no series, or series of nothing but empty values; rows make it not empty', () => {
    expect(resultIsEmpty(result({}))).toBe(true)
    expect(resultIsEmpty(null)).toBe(false)
    expect(resultIsEmpty(result({ traces: [{}] as never }))).toBe(false)
  })
})

describe('the AI proposal check (set_query)', () => {
  const draft = (): EditorDraft => ({
    form: panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }),
    place: { section: 0, x: '0', y: '0', w: '6', h: '4' },
    time: { from: 'now-1h', to: 'now' },
  })
  const run = (expr: string) => applyActions(draft(), [{ id: 'set_query', args: { ref_id: 'A', expr } }], { suggested: [] })

  it('lets a proposal through while the parser is not loaded, so nothing waits', () => {
    expect(run('sum(').refused).toEqual([])
  })

  it('refuses a proposal that does not parse once it is, and takes a valid one', async () => {
    await loadParser('promql')
    expect(run('sum(rate(x[5m])').refused).toEqual([{ id: expect.anything(), reason: 'query_syntax', detail: expect.objectContaining({ key: 'unclosed' }) }])
    expect(run('sum(rate(x[5m]))').refused).toEqual([])
  })
})

describe('the words of the check', () => {
  it('are in en and ko with the same keys', () => {
    const read = (f: string) => (JSON.parse(readFileSync(new URL(`../locales/${f}.json`, import.meta.url), 'utf8')) as { dashboards: { explore: { check: Record<string, unknown> } } }).dashboards.explore.check
    const keys = (o: Record<string, unknown>): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v ? keys(v as Record<string, unknown>).map((s) => `${k}.${s}`) : [k]))
    expect(keys(read('ko')).sort()).toEqual(keys(read('en')).sort())
    expect(keys(read('en'))).toEqual(expect.arrayContaining(['grammar.prometheus', 'grammar.loki', 'grammar.victorialogs', 'grammar.tempo', 'syntax', 'checking']))
  })
})
