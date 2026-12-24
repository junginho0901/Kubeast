import { describe, expect, it } from 'vitest'

import type { LogSearchLine } from '@/services/api/types'
import { columnValues, fieldsOf, labelSplit, resolutionOf, timeText, TONE_MAX_CHARS, tonePieces, valueStats } from './lineView'

const mk = (over: Partial<LogSearchLine> = {}): LogSearchLine => ({ ts: '2026-12-11T10:00:00.123456789Z', line: 'x', namespace: 'apps', pod: 'web-1', container: 'main', ...over })

describe('the time of a line', () => {
  it('shows the fraction the line has, three digits for ms and nine for ns, padded with zeros', () => {
    const base = timeText('2026-12-11T10:00:00Z')
    expect(timeText('2026-12-11T10:00:00.123456789Z', 'ns')).toBe(`${timeText('2026-12-11T10:00:00Z')}.123456789`)
    expect(timeText('2026-12-11T10:00:00.123456789Z', 'ms')).toBe(`${base}.123`)
    expect(timeText('2026-12-11T10:00:00.5Z', 'ns')).toBe(`${base}.500000000`)
    expect(timeText('2026-12-11T10:00:00Z', 'ms')).toBe(`${base}.000`)
    expect(timeText('2026-12-11T10:00:00.123Z')).toBe(base)
  })
  it('reads the resolution option in its short and long names, and anything else as none', () => {
    expect(['ms', 'Milliseconds', 'ns', 'Nanoseconds', 'x', undefined].map(resolutionOf)).toEqual(['ms', 'ms', 'ns', 'ns', undefined, undefined])
  })
})

describe('unique labels', () => {
  it('leaves out the labels every line shares and keeps the others, saying the shared ones once', () => {
    const lines = [mk(), mk({ pod: 'web-2' }), mk({ pod: 'web-3', container: 'side' })]
    const s = labelSplit(lines)
    expect(s.common).toEqual([{ name: 'namespace', value: 'apps' }])
    expect(lines.map((l) => s.unique(l))).toEqual(['web-1/main', 'web-2/main', 'web-3/side'])
  })
  it('shares nothing for a single line, so its labels all show', () => {
    const s = labelSplit([mk()])
    expect(s.common).toEqual([])
    expect(s.unique(mk())).toBe('apps/web-1/main')
  })
})

describe('colour for the parts of a line', () => {
  it('finds strings, numbers, keys and comments, and leaves the rest alone', () => {
    const p = tonePieces('level=info msg="hello world" took 12ms # note')
    expect(p.filter((x) => x.tone).map((x) => [x.tone, x.text])).toEqual([['key', 'level'], ['key', 'msg'], ['string', '"hello world"'], ['number', '12ms'], ['comment', ' # note']])
    expect(p.map((x) => x.text).join('')).toBe('level=info msg="hello world" took 12ms # note')
  })
  it('colours only the first part of a long line and leaves the rest as plain text, whatever the line holds', () => {
    const word = 'a'.repeat(32_000)
    const pieces = tonePieces(word)
    expect(pieces.map((x) => x.text).join('')).toBe(word)
    // the work is bounded by the part coloured: nothing past it carries a tone, and the tail is one piece
    expect(pieces[pieces.length - 1].text).toHaveLength(32_000 - TONE_MAX_CHARS)
    expect(pieces[pieces.length - 1].tone).toBeUndefined()
    const jwt = `token=${'eyJhbGciOi.'.repeat(3_054)}`
    expect(jwt.length).toBeGreaterThan(33_000)
    const p2 = tonePieces(jwt)
    expect(p2.map((x) => x.text).join('')).toBe(jwt)
    expect(p2.filter((x) => x.tone).every((x) => x.text.length <= 64 + 1)).toBe(true)
    expect(p2.filter((x) => x.tone).reduce((n, x) => n + x.text.length, 0)).toBeLessThanOrEqual(TONE_MAX_CHARS)
  })

  it('finishes a 32,000-character line far inside the time the unbounded pattern took (2.4 s)', () => {
    const t0 = performance.now()
    tonePieces('a'.repeat(32_000))
    tonePieces(`token=${'eyJhbGciOi.'.repeat(3_054)}`)
    expect(performance.now() - t0).toBeLessThan(500)
  })

  it('does not cut a character of two code units at the end of the coloured part', () => {
    const text = `${'a'.repeat(TONE_MAX_CHARS - 1)}😀tail`
    const pieces = tonePieces(text)
    expect(pieces.map((x) => x.text).join('')).toBe(text)
    const head = pieces.slice(0, -1).map((x) => x.text).join('')
    expect(head).toHaveLength(TONE_MAX_CHARS - 1)
    expect(pieces[pieces.length - 1].text.startsWith('😀')).toBe(true)
  })

  it('keeps a key of up to 64 characters and does not take a longer word as one', () => {
    expect(tonePieces(`${'k'.repeat(64)}=1`).filter((x) => x.tone === 'key').map((x) => x.text.length)).toEqual([64])
    expect(tonePieces(`${'k'.repeat(200)}=1`).filter((x) => x.tone === 'key').every((x) => x.text.length <= 64)).toBe(true)
  })

  it('returns the text whole when it has nothing to colour, and never alters a character', () => {
    expect(tonePieces('plain words')).toEqual([{ text: 'plain words' }])
    const t = '<img src=x onerror=alert(1)> "a<b>"'
    expect(tonePieces(t).map((x) => x.text).join('')).toBe(t)
  })
})

describe('columns and counts of fields', () => {
  const lines = [mk({ line: '{"a":{"b":"one"},"n":1}' }), mk({ line: '{"a":{"b":"two"},"n":2}' }), mk({ line: '{"a":{"b":"one"}}' }), mk({ line: 'not json' })]
  const levels = lines.map(() => 'other' as const)
  it('reads a column from a label, the level or a path in a JSON line, and nothing from a line without it', () => {
    expect(columnValues(lines[0], 'error', ['pod', 'level', 'a.b', 'json.n', 'zzz'])).toEqual(['web-1', 'error', 'one', '1', ''])
    expect(columnValues(lines[3], 'other', ['a.b'])).toEqual([''])
  })
  it('takes the fields an option names, at most six, text only', () => {
    expect(fieldsOf(['a', 1, '', ' ', 'b'])).toEqual(['a', 'b'])
    expect(fieldsOf(Array.from({ length: 9 }, (_, i) => `f${i}`))).toHaveLength(6)
    expect(fieldsOf('x')).toEqual([])
  })
  it('counts the values of a field among the lines that have it, most first', () => {
    expect(valueStats(lines, levels, 'json.a.b')).toEqual({ values: [{ value: 'one', count: 2 }, { value: 'two', count: 1 }], of: 3, more: 0 })
    expect(valueStats(lines, levels, 'pod', 1)).toEqual({ values: [{ value: 'web-1', count: 4 }], of: 4, more: 0 })
  })
})
