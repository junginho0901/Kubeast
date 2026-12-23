import { describe, expect, it } from 'vitest'
import { csvOf } from './csv'
import type { PanelResult } from './common'

const ESC = String.fromCharCode(27)

function logsResult(line: string): PanelResult {
  return {
    frames: [],
    moreSeries: 0,
    logs: [{ ts: '2026-01-01T00:00:00Z', namespace: 'ns', pod: 'p', container: 'c', line }],
    logsTruncated: false,
  } as unknown as PanelResult
}

describe('logs CSV', () => {
  it('writes a log line without its ANSI colour codes', () => {
    const csv = csvOf(logsResult(`${ESC}[31mERR${ESC}[0m boom`)) ?? ''
    expect(csv).not.toContain(ESC)
    expect(csv.split('\r\n')[1]).toBe('2026-01-01T00:00:00Z,ns,p,c,ERR boom')
  })

  it('defuses a formula that only starts once the colour code is gone', () => {
    const csv = csvOf(logsResult(`${ESC}[31m=HYPERLINK("x")`)) ?? ''
    expect(csv.split('\r\n')[1]).toBe('2026-01-01T00:00:00Z,ns,p,c,"\'=HYPERLINK(""x"")"')
  })

  it('leaves a line with no codes as it is', () => {
    const csv = csvOf(logsResult('plain line')) ?? ''
    expect(csv.split('\r\n')[1]).toBe('2026-01-01T00:00:00Z,ns,p,c,plain line')
  })
})
