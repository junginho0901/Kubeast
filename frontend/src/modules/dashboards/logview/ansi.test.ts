import { describe, expect, it } from 'vitest'

import { copiedLines, rangeOf } from '../panels/logLines'
import { ansiPieces, stripAnsi } from './ansi'

const ESC = '\x1b'

describe('ANSI colour codes in a log line', () => {
  it('turns colour and bold codes into pieces and resets', () => {
    const pieces = ansiPieces(`a ${ESC}[1;31mfail${ESC}[0m b ${ESC}[32mok${ESC}[39m c`)
    expect(pieces).toEqual([
      { text: 'a ' },
      { text: 'fail', tone: 'crit', bold: true },
      { text: ' b ' },
      { text: 'ok', tone: 'ok' },
      { text: ' c' },
    ])
  })

  it('reads bright codes like the plain ones and skips 256 and true colour', () => {
    expect(ansiPieces(`${ESC}[93mw${ESC}[38;5;196mx${ESC}[38;2;1;2;3my`).map((p) => [p.text, p.tone])).toEqual([['w', 'warn'], ['x', 'warn'], ['y', 'warn']])
  })

  it('drops every other escape sequence: cursor moves, erase, a window title, a link, a lone ESC', () => {
    const line = `x${ESC}[2Jy${ESC}[1;1Hz${ESC}]0;title\x07w${ESC}]8;;http://evil.example${ESC}\\link${ESC}]8;;${ESC}\\${ESC}`
    expect(stripAnsi(line)).toBe('xyzwlink')
    expect(ansiPieces(line).map((p) => p.text).join('')).toBe('xyzwlink')
  })

  it('holds no markup: text is returned as text, whatever it looks like', () => {
    const pieces = ansiPieces(`${ESC}[31m<img src=x onerror=alert(1)>${ESC}[0m`)
    expect(pieces).toEqual([{ text: '<img src=x onerror=alert(1)>', tone: 'crit' }])
  })

  it('leaves a plain line as one piece and removes control characters', () => {
    expect(ansiPieces('plain')).toEqual([{ text: 'plain' }])
    expect(stripAnsi('a\x07b\x08c\td')).toBe('abc\td')
  })
})

describe('choosing and copying log lines', () => {
  const rows = [
    { ts: '2026-01-01T00:00:00Z', namespace: 'n', pod: 'p', container: 'c', line: `${ESC}[31mone${ESC}[0m` },
    { ts: '2026-01-01T00:00:01Z', line: 'two' },
    { ts: '2026-01-01T00:00:02Z', namespace: 'n', pod: 'q', line: 'three' },
  ]

  it('takes a range in either order, inside the list', () => {
    expect(rangeOf(1, 3, 5)).toEqual([1, 2, 3])
    expect(rangeOf(3, 1, 5)).toEqual([1, 2, 3])
    expect(rangeOf(0, 9, 3)).toEqual([0, 1, 2])
    expect(rangeOf(0, -1, 0)).toEqual([])
  })

  it('copies time, labels and the line without colour codes, in list order', () => {
    expect(copiedLines(rows, new Set([2, 0]))).toBe('2026-01-01T00:00:00Z n/p/c one\n2026-01-01T00:00:02Z n/q three')
    expect(copiedLines(rows, new Set([1, 7, -1]))).toBe('2026-01-01T00:00:01Z two')
    expect(copiedLines(rows, new Set())).toBe('')
  })
})
