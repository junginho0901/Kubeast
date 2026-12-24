import { describe, expect, it } from 'vitest'

import type { LogSearchLine } from '@/services/api/types'
import { canContext, contextParams, contextRows, CONTEXT_READ } from './context'
import { jsonFields, jsonText, lineAsText, stepDrawer } from './drawer'
import { densityOf, facetsOf, jsonValue, keptBy, togglePick, valueOf } from './facets'
import { detailOf, onlyNamespace, patternsFailure, patternsPath } from './patterns'
import { appendTail, canTail, onlyPodLine, tailUrl, TAIL_KEPT } from './tail'
import { selectorOf } from './patterns'
import { barAt, barHeights, narrowTo, volumeOf } from './volume'
import { PAGE_SIZE, WINDOW_AFTER, pageOf, topOf, windowOf } from './window'

const line = (ts: string, text: string, over: Partial<LogSearchLine> = {}): LogSearchLine => ({ ts, line: text, namespace: 'apps', pod: 'web-1', container: 'main', ...over })

describe('the volume bars', () => {
  const from = Date.parse('2026-12-11T10:00:00Z')
  const to = Date.parse('2026-12-11T10:10:00Z')
  const rows = [
    { ts: '2026-12-11T10:00:30Z', level: 'error' as const },
    { ts: '2026-12-11T10:00:40Z', level: 'other' as const },
    { ts: '2026-12-11T10:05:00Z', level: 'warn' as const },
    { ts: '2026-12-11T10:10:00Z', level: 'other' as const },
    { ts: '2026-12-11T11:00:00Z', level: 'error' as const },
    { ts: 'not a time', level: 'error' as const },
  ]

  it('counts the lines into equal spans by level, the last bar holding the end, and counts what lies outside', () => {
    const v = volumeOf(rows, from, to, 10)!
    expect(v.bars).toHaveLength(10)
    expect(v.bars[0]).toMatchObject({ error: 1, other: 1, total: 2 })
    expect(v.bars[5]).toMatchObject({ warn: 1, total: 1 })
    expect(v.bars[9]).toMatchObject({ other: 1, total: 1 })
    expect(v.outside).toBe(2)
    expect(v.max).toBe(2)
  })

  it('marks the spans before the oldest line held as unread when the store cut the list, and none otherwise', () => {
    const cut = from + 4 * 60_000 + 30_000
    const v = volumeOf(rows, from, to, 10, cut)!
    expect(v.bars.map((b) => b.unread)).toEqual([true, true, true, true, true, false, false, false, false, false])
    expect(volumeOf(rows, from, to, 10)!.bars.some((b) => b.unread)).toBe(false)
  })

  it('is none for a range that is not one', () => {
    expect(volumeOf(rows, to, from)).toBeNull()
    expect(volumeOf(rows, NaN, to)).toBeNull()
    expect(volumeOf(rows, from, to, 0)).toBeNull()
  })

  it('narrows to the span of a drag in either direction, and not for one bar', () => {
    const v = volumeOf(rows, from, to, 10)!
    expect(narrowTo(v, 2, 4)).toEqual({ fromMs: from + 2 * 60_000, toMs: from + 5 * 60_000 })
    expect(narrowTo(v, 4, 2)).toEqual(narrowTo(v, 2, 4))
    expect(narrowTo(v, 3, 3)).toBeNull()
    expect(narrowTo(v, 0, 10)).toBeNull()
  })

  it('finds the bar under the pointer and stacks the level parts in percent of the tallest', () => {
    const v = volumeOf(rows, from, to, 10)!
    expect(barAt(v, 0)).toBe(0)
    expect(barAt(v, 0.55)).toBe(5)
    expect(barAt(v, 1)).toBe(9)
    expect(barHeights(v.bars[0], v.max)).toEqual({ error: 50, warn: 0, other: 50 })
  })
})

describe('level density and facets', () => {
  const lines = [line('t1', 'a', { pod: 'web-1' }), line('t2', 'b', { pod: 'web-2' }), line('t3', 'c', { pod: 'web-2', service: 'api' }), line('t4', 'd', { pod: 'web-2', namespace: 'apps' })]
  const levels = ['error', 'other', 'warn', 'other'] as const

  it('counts the levels', () => {
    expect(densityOf([...levels])).toEqual({ error: 1, warn: 1, other: 2, total: 4 })
  })

  it('offers a field only where the lines differ in it, by count, and the level only with more than one', () => {
    const facets = facetsOf(lines, [...levels])
    expect(facets.map((f) => f.field)).toEqual(['level', 'pod'])
    expect(facets[1].values).toEqual([{ value: 'web-2', count: 3 }, { value: 'web-1', count: 1 }])
    expect(facetsOf([line('t', 'x')], ['other'])).toEqual([])
  })

  it('keeps the lines an include names (alternatives within a field), and drops those an exclude names', () => {
    const l = [...levels]
    expect(keptBy(lines, l, [])).toEqual([0, 1, 2, 3])
    expect(keptBy(lines, l, [{ field: 'pod', value: 'web-1', mode: 'include' }, { field: 'pod', value: 'web-2', mode: 'include' }])).toEqual([0, 1, 2, 3])
    expect(keptBy(lines, l, [{ field: 'level', value: 'error', mode: 'include' }])).toEqual([0])
    expect(keptBy(lines, l, [{ field: 'pod', value: 'web-2', mode: 'exclude' }])).toEqual([0])
    expect(keptBy(lines, l, [{ field: 'pod', value: 'web-2', mode: 'include' }, { field: 'level', value: 'other', mode: 'exclude' }])).toEqual([2])
  })

  it('takes a pick off when asked again and swaps the mode of the same value', () => {
    const a = { field: 'pod' as const, value: 'web-1', mode: 'include' as const }
    expect(togglePick([], a)).toEqual([a])
    expect(togglePick([a], a)).toEqual([])
    expect(togglePick([a], { ...a, mode: 'exclude' })).toEqual([{ ...a, mode: 'exclude' }])
  })

  it('reads a JSON line\'s field by its path and says none for a line that is not JSON', () => {
    const j = line('t', '{"http":{"status":503},"user":"a"}')
    expect(jsonValue(j, 'http.status')).toBe('503')
    expect(jsonValue(j, 'user')).toBe('a')
    expect(jsonValue(j, 'nope')).toBeUndefined()
    expect(jsonValue(line('t', 'plain'), 'x')).toBeUndefined()
    expect(valueOf(j, 'other', 'json.http.status')).toBe('503')
    expect(keptBy([j, line('t', 'plain')], ['other', 'other'], [{ field: 'json.http.status', value: '503', mode: 'include' }])).toEqual([0])
  })
})

describe('the line drawer', () => {
  it('lists a JSON line\'s keys with nested ones by path, and the indented object', () => {
    const text = '{"level":"error","http":{"status":503,"path":"/a"},"tags":["x","y"],"gone":null}'
    expect(jsonFields(text).map((f) => [f.name, f.value])).toEqual([['level', 'error'], ['http.status', '503'], ['http.path', '/a'], ['tags', '["x","y"]']])
    expect(jsonFields(text)[1].field).toBe('json.http.status')
    expect(jsonText(text)).toContain('\n  "http": {')
    expect(jsonFields('plain text')).toEqual([])
    expect(jsonText('plain text')).toBeNull()
    expect(jsonFields('{broken')).toEqual([])
  })

  it('clips a long value and stops at the most fields', () => {
    const big = JSON.stringify(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, 'x'.repeat(600)])))
    const fields = jsonFields(big)
    expect(fields).toHaveLength(60)
    expect(fields[0].value.length).toBe(501)
  })

  it('writes a line as text and keeps Up and Down inside the list', () => {
    expect(lineAsText(line('t', 'hello'))).toBe('t apps/web-1/main hello')
    expect(stepDrawer(0, 'ArrowUp', 5)).toBe(0)
    expect(stepDrawer(4, 'ArrowDown', 5)).toBe(4)
    expect(stepDrawer(2, 'ArrowDown', 5)).toBe(3)
    expect(stepDrawer(0, 'ArrowDown', 0)).toBe(-1)
  })
})

describe('the context read', () => {
  const at = line('2026-12-11T10:00:30Z', 'the line')

  it('is one read of the line\'s pod and container around its time, and none for a line without place or time', () => {
    expect(contextParams(at)).toEqual({ namespace: 'apps', pod: 'web-1', container: 'main', start: '2026-12-11T10:00:00.000Z', end: '2026-12-11T10:01:00.000Z', limit: CONTEXT_READ })
    expect(canContext(line('bad', 'x'))).toBe(false)
    expect(contextParams(line('2026-12-11T10:00:30Z', 'x', { pod: '' }))).toBeNull()
    expect(contextParams(line('2026-12-11T10:00:30Z', 'x', { container: '' }))).not.toHaveProperty('container')
  })

  it('shows the lines in time order, a few either side, and puts the line in when the read did not return it', () => {
    const read = Array.from({ length: 30 }, (_, i) => line(`2026-12-11T10:00:${String(i).padStart(2, '0')}Z`, `l${i}`)).reverse()
    const rows = contextRows(read, line('2026-12-11T10:00:15Z', 'l15'), true, 3)
    expect(rows.before.map((r) => r.line)).toEqual(['l12', 'l13', 'l14'])
    expect(rows.line.line).toBe('l15')
    expect(rows.after.map((r) => r.line)).toEqual(['l16', 'l17', 'l18'])
    expect(rows.cut).toBe(true)
    const missing = contextRows(read, line('2026-12-11T10:00:15.5Z', 'mine'), false, 2)
    expect(missing.before.map((r) => r.line)).toEqual(['l14', 'l15'])
    expect(missing.line.line).toBe('mine')
    expect(missing.after.map((r) => r.line)).toEqual(['l16', 'l17'])
  })
})

describe('the live tail', () => {
  it('names the followed log of the line\'s pod and container on the panel\'s cluster, and none for a line without a pod', () => {
    expect(tailUrl(line('t', 'x'), 'c-1')).toBe('/api/v1/cluster/namespaces/apps/pods/web-1/logs/stream?container=main&tail_lines=50&cluster=c-1')
    expect(tailUrl(line('t', 'x', { container: '' }), undefined)).toBe('/api/v1/cluster/namespaces/apps/pods/web-1/logs/stream?tail_lines=50')
    expect(tailUrl(line('t', 'x', { pod: '' }), 'c-1')).toBeNull()
    expect(canTail(line('t', 'x', { namespace: '' }))).toBe(false)
  })

  it('keeps the last lines only', () => {
    let kept: string[] = []
    for (let i = 0; i < TAIL_KEPT + 5; i++) kept = appendTail(kept, `l${i}`)
    expect(kept).toHaveLength(TAIL_KEPT)
    expect(kept[0]).toBe('l5')
    expect(kept[TAIL_KEPT - 1]).toBe(`l${TAIL_KEPT + 4}`)
    expect(appendTail(['a', 'b'], 'c', 2)).toEqual(['b', 'c'])
  })

  it('offers following in the toolbar only where every line is of one pod and container', () => {
    expect(onlyPodLine([line('1', 'a'), line('2', 'b')])?.pod).toBe('web-1')
    expect(onlyPodLine([line('1', 'a'), line('2', 'b', { pod: 'web-2' })])).toBeUndefined()
    expect(onlyPodLine([])).toBeUndefined()
  })
})

describe('the patterns read', () => {
  it('takes a namespace\'s route where every line is of one, else the cluster\'s', () => {
    expect(onlyNamespace([{ namespace: 'a' }, { namespace: 'a' }])).toBe('a')
    expect(onlyNamespace([{ namespace: 'a' }, { namespace: 'b' }])).toBeUndefined()
    expect(patternsPath('a b')).toBe('/cluster/namespaces/a%20b/logsearch/patterns')
    expect(patternsPath()).toBe('/cluster/logsearch/patterns')
  })

  it('tells the pattern ingester being off from other failures, as the server words it', () => {
    const off = { response: { data: { detail: 'log patterns not served by this log store (Loki needs pattern_ingester.enabled)' } } }
    expect(patternsFailure(detailOf(off))).toBe('notServed')
    expect(patternsFailure(detailOf({ response: { data: { detail: 'timeout' } } }))).toBe('other')
    expect(patternsFailure(detailOf(new Error('x')))).toBe('other')
  })
})

describe('the window and the pages', () => {
  it('draws a short list whole', () => {
    expect(windowOf(WINDOW_AFTER, 0, 400)).toEqual({ start: 0, end: WINDOW_AFTER, before: 0, after: 0 })
  })

  it('draws the rows in view and a few more either side, the space above and below kept as heights', () => {
    const w = windowOf(1000, 2000, 400)
    expect(w).toEqual({ start: 92, end: 128, before: 1840, after: 17440 })
    expect(w.before + (w.end - w.start) * 20 + w.after).toBe(20000)
    expect(windowOf(1000, 99999, 400).end).toBe(1000)
    expect(windowOf(1000, -5, 400).start).toBe(0)
  })

  it('puts a row near the top of the view', () => {
    expect(topOf(0)).toBe(0)
    expect(topOf(50)).toBe(980)
  })

  it('cuts pages and holds the asked page to the pages there are', () => {
    const rows = Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, i) => i)
    expect(pageOf(rows, 0).shown).toHaveLength(PAGE_SIZE)
    expect(pageOf(rows, 2)).toMatchObject({ offset: PAGE_SIZE * 2, pages: 3 })
    expect(pageOf(rows, 2).shown).toHaveLength(5)
    expect(pageOf(rows, 9).page).toBe(2)
    expect(pageOf([], 0)).toMatchObject({ shown: [], pages: 1 })
  })
})

describe('the stream selector of the patterns screen', () => {
  it('is the one a log query begins with, quotes and braces in values included, and none for the rest', () => {
    expect(selectorOf('{app="web"} |= "x"')).toBe('{app="web"}')
    expect(selectorOf('  {app="a}b", ns=~"x\\"}"} | json')).toBe('{app="a}b", ns=~"x\\"}"}')
    expect(selectorOf('{}')).toBeUndefined()
    expect(selectorOf('rate({app="web"}[5m])')).toBeUndefined()
    expect(selectorOf('{app="web"')).toBeUndefined()
    expect(selectorOf(undefined)).toBeUndefined()
  })
})
