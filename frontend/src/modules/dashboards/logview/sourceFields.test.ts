import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { LogFieldSources, LogSearchLine } from '@/services/api/types'
import { jsonFields, labelFields, markSources, mergeSources, sourcesOf, tagSources } from './drawer'

// What k8s-service answered for three Loki answers (written by its logsearch test, testdata/loki-shape/cases.json).
const cases: { name: string; lines: LogSearchLine[]; fieldSources: LogFieldSources }[] = JSON.parse(readFileSync(new URL('../../../../../services/k8s-service-go/internal/logsearch/testdata/loki-shape/cases.json', import.meta.url), 'utf8'))
const byName = (n: string) => cases.find((c) => c.name === n)!
const marks = (rows: ReturnType<typeof labelFields>) => Object.fromEntries(rows.filter((r) => r.source).map((r) => [r.name, r.source]))

describe('field sources of a line', () => {
  it('Loki 3.7 answer: label rows are Label, the trace ID is Metadata, level has none', () => {
    const c = byName('loki-3.7')
    const out = markSources(labelFields(c.lines[0]!, 'error'), c.fieldSources)
    expect(marks(out)).toEqual({ namespace: 'label', pod: 'label', container: 'label', traceId: 'metadata' })
  })

  it('pod as structured metadata is Metadata, the other rows keep Label', () => {
    const c = byName('pod-in-metadata')
    expect(c.lines[0]!.pod).toBe('web-0')
    expect(marks(markSources(labelFields(c.lines[0]!, 'other'), c.fieldSources))).toMatchObject({ pod: 'metadata', namespace: 'label' })
  })

  it('a JSON row the parser extracted is Parsed, matched by its name and not its value', () => {
    const c = byName('parsed')
    const rows = markSources([...labelFields(c.lines[0]!, 'other'), ...jsonFields(c.lines[0]!.line)], c.fieldSources)
    expect(marks(rows)).toMatchObject({ msg: 'parsed', traceId: 'metadata' })
    const nested = markSources(jsonFields('{"user":{"id":"7"},"x":"7"}'), { parsed: ['user_id'] })
    expect(marks(nested)).toEqual({ 'user.id': 'parsed' })
  })

  it('no source table (older Loki): the rows as they are', () => {
    const rows = labelFields(byName('loki-3.7').lines[0]!, 'error')
    expect(markSources(rows, undefined)).toBe(rows)
  })

  it('windows of a read: one with no table does not vote, a row named two ways is left out', () => {
    const a: LogFieldSources = { rows: { pod: 'label', traceId: 'metadata' }, parsed: ['a'] }
    const b: LogFieldSources = { rows: { pod: 'label', traceId: 'label', service: 'label' }, parsed: ['b'] }
    expect(mergeSources(a, b)).toEqual({ rows: { pod: 'label', service: 'label' }, parsed: ['a', 'b'] })
    expect(mergeSources(a, undefined)).toBe(a)
    expect(mergeSources(undefined, a)).toBe(a)
    expect(mergeSources(a, {})).toBe(a)
    expect(mergeSources({}, a)).toBe(a)
    expect(mergeSources({ rows: { namespace: 'label', pod: 'label' } }, { rows: { pod: 'label', service: 'label' } })?.rows).toEqual({ namespace: 'label', pod: 'label', service: 'label' })
  })

  it('a line keeps the table of the read it came from', () => {
    const [x, y] = [{ ...byName('loki-3.7').lines[0]! }, { ...byName('pod-in-metadata').lines[0]! }]
    tagSources([x], byName('loki-3.7').fieldSources)
    tagSources([y], byName('pod-in-metadata').fieldSources)
    expect(marks(markSources(labelFields(x, 'other'), sourcesOf(x)))).toMatchObject({ pod: 'label' })
    expect(marks(markSources(labelFields(y, 'other'), sourcesOf(y)))).toMatchObject({ pod: 'metadata' })
    tagSources([x], undefined)
    expect(sourcesOf({ ...x })).toBeUndefined()
  })
})
