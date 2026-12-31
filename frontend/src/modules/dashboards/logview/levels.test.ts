import { describe, expect, it } from 'vitest'

import type { LogSearchLine } from '@/services/api/types'
import { screenLineNote } from '../ai/notes'
import { linesText } from './linesText'
import { attachLabels, labelFields, labelGroups } from './drawer'
import { densityOf, facetsOf, isLevelGroup, keptBy } from './facets'
import { levelGroup, lineLevel } from './levels'
import { columnValues, dedupRuns, logOptionsOf, streamSplit } from './lineView'
import { pinnedValues, setsOf } from './pins'

const line = (text: string, more: Partial<LogSearchLine> = {}): LogSearchLine => ({ ts: '2026-12-01T00:00:00Z', line: text, namespace: 'shop', pod: 'web-1', container: 'app', ...more })

describe('the level of a line', () => {
  it('follows the level the labels name, and reads the text where the value is no level word', () => {
    const words = ['FATAL', '0', '1', '2', 'panic', 'eror', '3', 'warning', '4', 'notice', 'informational', '5', '6', 'dbug', '7', 'Trace', ' WARN ', 'whatever', '50', 'Level(-1)']
    expect(words.map((level) => lineLevel(line('ERROR failed', { level })))).toEqual(
      ['critical', 'critical', 'critical', 'critical', 'critical', 'error', 'error', 'warn', 'warn', 'info', 'info', 'info', 'info', 'debug', 'debug', 'trace', 'warn', 'error', 'error', 'error'])
  })

  it('reads the text where there is no label, and error and warn as before', () => {
    const texts = ['FATAL out of memory', 'INFO failed to connect', 'level=warn retry', 'INFO started', 'level=debug x', '"level":"trace"', 'NOTICE rotated', 'I0102 12:00:00.000000 1 a.go:1] ok', 'nothing here']
    expect(texts.map((t) => lineLevel(line(t)))).toEqual(['error', 'info', 'warn', 'info', 'debug', 'trace', 'info', 'info', 'other'])
  })

  it('counts critical with error, and the rest apart from both', () => {
    expect((['critical', 'error', 'warn', 'info', 'debug', 'trace', 'other'] as const).map(levelGroup)).toEqual(['error', 'error', 'warn', 'other', 'other', 'other', 'other'])
    expect(densityOf(['critical', 'info', 'info'])).toEqual({ error: 0, warn: 0, other: 0, critical: 1, info: 2, total: 3 })
  })

  it('reads a pinned error or other as the group it was saved as, and a chip as its own level', () => {
    const lines = [line('a'), line('b'), line('c'), line('d')]
    const levels = ['critical', 'error', 'info', 'other'] as const
    const pins = setsOf([{ id: 'm', owner_user_id: 'me', visibility: 'private', state: { pins: [{ field: 'level', value: 'error' }, { field: 'level', value: 'other' }, { field: 'level', value: 'info' }] } }], 'me')
    expect(pinnedValues(pins, lines, [...levels]).map((v) => [v.value, v.count])).toEqual([['error', 2], ['other', 2], ['info', 1]])
    expect(keptBy(lines, [...levels], [{ field: 'level', value: 'error', mode: 'include', group: true }])).toEqual([0, 1])
    expect(keptBy(lines, [...levels], [{ field: 'level', value: 'error', mode: 'include' }])).toEqual([1])
    expect(keptBy(lines, [...levels], [{ field: 'level', value: 'other', mode: 'exclude', group: true }])).toEqual([0, 1])
    expect([isLevelGroup('level', 'warn'), isLevelGroup('pod', 'error')]).toEqual([false, false])
    expect(facetsOf(lines, [...levels]).find((f) => f.field === 'level')?.values).toHaveLength(4)
  })
})

describe('the labels of a line', () => {
  const streams: Record<string, string>[] = [{ app: 'web', pod: 'a', level: 'info', detected_level: 'info' }, { app: 'web', pod: 'b' }]

  it('gives each line its own answer\'s stream, one object for a stream, and drops the place', () => {
    const first = [line('x', { stream: 0 }), line('y', { stream: 0 })]
    const second = [line('z', { stream: 0 }), line('w')]
    attachLabels(first, streams, false)
    attachLabels(second, [streams[1]], true)
    expect(first[0].streamLabels).toBe(first[1].streamLabels)
    expect(first[0].streamLabels?.pod).toBe('a')
    expect(second[0].streamLabels?.pod).toBe('b')
    expect(second[1].streamLabels).toBeUndefined()
    expect([first[0].stream, first[0].labelsCut, second[1].labelsCut]).toEqual([undefined, undefined, true])
  })

  it('shows the stream labels the lines do not share, without the level ones', () => {
    const lines = [line('x', { streamLabels: streams[0] }), line('y', { streamLabels: streams[1] }), line('z')]
    const split = streamSplit(lines)
    expect(split.common).toEqual(['app=web'])
    expect(lines.map(split.unique)).toEqual([['pod=a'], ['pod=b'], null])
  })

  it('fills an empty column from the stream labels, then the other fields', () => {
    const l = line('{"code":"from json"}', { streamLabels: { app: 'web', pod: 'label' }, fields: { code: 'from field', trace: 't' } })
    expect(columnValues(l, 'other', ['pod', 'code', 'app', 'trace', 'constructor'])).toEqual(['web-1', 'from json', 'web', 't', ''])
  })

  it('groups a line\'s labels and fields apart from the list the AI note takes, and does not copy a cut value', () => {
    const l = line('x', { streamLabels: { app: 'web' }, fields: { meta: 'm', code: `${'a'.repeat(500)}…` } })
    expect(labelGroups(l, { parsed: ['code'] }).map((g) => [g.name, g.rows.map((r) => [r.name, r.cut])])).toEqual([['streamLabels', [['app', false]]], ['metadata', [['meta', false]]], ['parsed', [['code', true]]]])
    expect(labelGroups(l, undefined).map((g) => g.name)).toEqual(['streamLabels', 'fields'])
    expect(labelFields(l, 'other').map((f) => f.name)).toEqual(['namespace', 'pod', 'container'])
  })

  it('saves the columns of the CSV and nothing else of a line', () => {
    const l = line('\u001b[31mred\u001b[0m', { streamLabels: { secret: 'label-value' }, fields: { token: 'field-value' } })
    for (const format of ['txt', 'json'] as const) {
      expect(linesText([l], format)).not.toMatch(/label-value|field-value/)
      expect(linesText([l], format)).not.toContain('\u001b')
    }
    expect(JSON.parse(linesText([l], 'json'))).toEqual([{ time: l.ts, namespace: 'shop', pod: 'web-1', container: 'app', line: 'red' }])
  })
})

describe('the switches and keys of the logs panel', () => {
  it('folds only lines that follow each other, ISO times left out or only punctuation kept', () => {
    const lines = ['2026-01-01T00:00:01Z miss', '2026-01-01T00:00:02.5+09:00 miss', 'other: 1', '2026-01-01T00:00:03Z miss'].map((t) => line(t))
    expect(dedupRuns(lines, 'exact').map((r) => r.count)).toEqual([2, 1, 1])
    expect(dedupRuns(['a=1, b', 'cd=234, e', 'f g'].map((t) => line(t)), 'signature').map((r) => r.count)).toEqual([2, 1])
  })

  it('reads showLevel before showLogLevel, and the switches only where they are written', () => {
    expect(logOptionsOf({ showLevel: true, showLogLevel: false }).showLevel).toBe(true)
    expect(logOptionsOf({ showLogLevel: false }).showLevel).toBe(false)
    expect(logOptionsOf({})).toMatchObject({ showLevel: true, controls: true, download: true, streamLabelRule: false, fieldsOnly: false, documentedDedup: false })
    expect(logOptionsOf({ showControls: false, allowDownload: false, 'kubeast.draw': { labels: 'unique', fieldsOnly: true, dedup: 'grafana' } })).toMatchObject({ controls: false, download: false, streamLabelRule: true, fieldsOnly: true, documentedDedup: true })
  })
})

describe('the AI note of a line of the screen', () => {
  it('takes no stream label or other field along, and keeps the three levels', () => {
    const l = line('request done', { level: 'info', streamLabels: { team: 'mark-label' }, fields: { trace: 'mark-field' } })
    const note = screenLineNote(l, lineLevel(l))
    expect(JSON.stringify(note)).not.toContain('mark-')
    expect(note).toMatchObject({ level: 'other' })
    expect((note.fields as { name: string }[]).map((f) => f.name)).not.toContain('level')
  })
})
