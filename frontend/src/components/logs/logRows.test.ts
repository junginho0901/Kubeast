import { describe, expect, it } from 'vitest'
import { LOG_KEPT, LineDedup, addRows, byLevel, clearRows, emptyStore, matchesIn, normStamp, resumeRows, rowText, shownPart, shownTail, LINE_SHOWN_CHARS } from './logRows'

const line = (text: string, stamp = '-', pod = 0) => ({ pod, name: pod < 0 ? '' : 'web-0', stamp, text })
const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => line(`line ${from + i}`))

describe('the lines a log view keeps', () => {
  it('drops the first line when the 5,001st comes, and counts it', () => {
    let s = addRows(emptyStore(), many(LOG_KEPT))
    expect(s.rows).toHaveLength(LOG_KEPT)
    expect(s.dropped).toBe(0)
    s = addRows(s, many(1, LOG_KEPT))
    expect(s.rows).toHaveLength(LOG_KEPT)
    expect(s.rows[0].text).toBe('line 1')
    expect(s.rows[LOG_KEPT - 1].text).toBe(`line ${LOG_KEPT}`)
    expect(s.dropped).toBe(1)
  })

  it('keeps the shown lines as they are while paused and holds what comes, up to 5,000', () => {
    let s = addRows(emptyStore(), many(10))
    const shown = s.rows
    s = addRows(s, many(3, 10), true)
    expect(s.rows).toBe(shown)
    expect(s.pending).toHaveLength(3)
    s = addRows(s, many(LOG_KEPT + 7, 13), true)
    expect(s.pending).toHaveLength(LOG_KEPT)
    expect(s.dropped).toBe(10)
    s = resumeRows(s)
    expect(s.pending).toHaveLength(0)
    expect(s.rows).toHaveLength(LOG_KEPT)
    expect(s.rows[LOG_KEPT - 1].text).toBe(`line ${13 + LOG_KEPT + 6}`)
  })

  it('gives each row a key that never repeats, also after a clear', () => {
    let s = addRows(emptyStore(), many(3))
    const keys = s.rows.map((r) => r.key)
    s = addRows(clearRows(s), many(2))
    expect(new Set([...keys, ...s.rows.map((r) => r.key)]).size).toBe(5)
  })
})

describe('the lines a reconnection reads again', () => {
  const at = (n: number) => `2026-12-19T10:00:0${n}.000000000Z`
  it('drops the ones already shown and keeps the new ones', () => {
    const d = new LineDedup()
    expect([1, 2, 3].map((n) => d.accept('web-0', at(n), `l${n}`))).toEqual([true, true, true])
    d.reconnected()
    // the server read 5 seconds before the last line: 2 and 3 again, then 4
    expect([2, 3, 4].map((n) => d.accept('web-0', at(n), `l${n}`))).toEqual([false, false, true])
    expect(d.accept('web-0', at(5), 'l5')).toBe(true)
  })

  it('keeps two equal lines that were shown twice and drops them as often', () => {
    const d = new LineDedup()
    d.accept('p', at(1), 'same')
    d.accept('p', at(1), 'same')
    d.reconnected()
    expect([d.accept('p', at(1), 'same'), d.accept('p', at(1), 'same'), d.accept('p', at(1), 'same')]).toEqual([false, false, true])
  })

  it('keeps two new lines alike that come while a stream is read again', () => {
    const d = new LineDedup()
    d.accept('p', at(1), 'same')
    d.reconnected()
    expect([d.accept('p', at(1), 'same'), d.accept('p', at(1), 'same'), d.accept('p', at(1), 'same')]).toEqual([false, true, true])
  })

  it('drops a replay that reaches back past the lines it remembers', () => {
    const d = new LineDedup()
    const stamp = (n: number) => `2026-12-19T10:00:00.${String(n).padStart(9, '0')}Z`
    const all = Array.from({ length: 3000 }, (_, n) => n)
    for (const n of all) d.accept('p', stamp(n), `l${n}`)
    d.reconnected()
    expect(all.filter((n) => d.accept('p', stamp(n), `l${n}`))).toEqual([])
    expect(d.accept('p', stamp(3000), 'new')).toBe(true)
  })

  it('loses nothing when a pod of the same name comes back on a node whose clock is behind', () => {
    const d = new LineDedup()
    const at = (ms: number) => new Date(Date.UTC(2026, 11, 19, 10) + ms).toISOString()
    // 5,000 lines in 50 seconds, then the new pod 5 seconds later on a clock 30 seconds behind
    for (let n = 0; n < 5000; n++) d.accept('db-0', at(n * 10), `old ${n}`)
    const back = 50_000 + 5_000 - 30_000
    const line = (n: number): [string, string, string] => ['db-0', at(back + n * 100), `new ${n}`]
    const first = Array.from({ length: 50 }, (_, n) => n)
    expect(first.filter((n) => d.accept(...line(n)))).toHaveLength(50)
    d.reconnected()
    expect(first.filter((n) => d.accept(...line(n)))).toEqual([])
    expect(Array.from({ length: 200 }, (_, n) => 50 + n).filter((n) => d.accept(...line(n)))).toHaveLength(200)
  })

  it('tells pods apart, and never drops a line with no stamp', () => {
    const d = new LineDedup()
    d.accept('a', at(1), 'x')
    d.reconnected()
    expect(d.accept('b', at(1), 'x')).toBe(true)
    expect(d.accept('a', '-', 'x')).toBe(true)
    expect(d.accept('a', at(1), 'x')).toBe(false)
  })

  it('does not drop anything before a reconnection', () => {
    const d = new LineDedup()
    expect([d.accept('p', at(1), 'x'), d.accept('p', at(1), 'x'), d.accept('p', at(0), 'x')]).toEqual([true, true, true])
  })

  it('compares stamps with their fraction padded', () => {
    expect(normStamp('2026-12-19T10:00:00.5Z')).toBe('2026-12-19T10:00:00.500000000Z')
    expect(normStamp('2026-12-19T10:00:00Z')).toBe('2026-12-19T10:00:00.000000000Z')
  })
})

describe('the level and text filters', () => {
  const rows = addRows(emptyStore(), [line('level=error boom'), line('level=warn slow'), line('level=info ok'), line('note', '-', -1)]).rows
  it('keeps warnings and errors, or errors only, and never the view\'s own note', () => {
    expect(byLevel(rows, 'all')).toHaveLength(4)
    expect(byLevel(rows, 'warn').map((r) => r.text)).toEqual(['level=error boom', 'level=warn slow', 'note'])
    expect(byLevel(rows, 'error').map((r) => r.text)).toEqual(['level=error boom', 'note'])
  })
  it('finds the lines that hold a text in any case', () => {
    expect(matchesIn(rows, 'SLOW')).toEqual([1])
    expect(matchesIn(rows, '  ')).toEqual([])
  })
})

describe('what a row shows', () => {
  it('puts the stamp before the text only when asked, and takes colour codes off', () => {
    const r = addRows(emptyStore(), [line('\x1b[31mred\x1b[0m', '2026-12-19T10:00:00Z')]).rows[0]
    expect(rowText(r, false)).toBe('red')
    expect(rowText(r, true)).toBe('2026-12-19T10:00:00Z red')
  })
  it('cuts a line past 8,000 characters until the whole is asked for', () => {
    const long = 'x'.repeat(LINE_SHOWN_CHARS + 5)
    expect(shownPart(long, false)).toHaveLength(LINE_SHOWN_CHARS)
    expect(shownPart(long, true)).toBe(long)
    expect(shownPart('short', false)).toBe('short')
  })
  it('tells the chat the last 1500 characters of what is shown, in order', () => {
    const rows = addRows(emptyStore(), many(600)).rows
    const tail = shownTail(rows, false)
    expect(tail).toHaveLength(1500)
    expect(tail.endsWith('line 599')).toBe(true)
    expect(shownTail([], false)).toBe('')
  })
})
