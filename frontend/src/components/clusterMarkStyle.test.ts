import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MARK_COLORS, markOf, markPatch, markProblem, markSummary } from './clusterMarkStyle'

describe('a cluster mark', () => {
  it('is whole only with one of four colours and a label of 1 to 16 characters', () => {
    expect(markOf({ color: 'red', label: ' PROD ' })).toEqual({ color: 'red', label: 'PROD' })
    expect(markOf({ color: 'red', label: '' })).toBeNull()
    expect(markOf({ color: 'pink', label: 'x' })).toBeNull()
    expect(markOf({ color: 'gray', label: 'x'.repeat(17) })).toBeNull()
    expect(markOf({ color: 'gray', label: 'a\u0007b' })).toBeNull()
    expect(markOf(null)).toBeNull()
    expect(markOf(undefined)).toBeNull()
  })

  it('refuses a colour without a label (colour alone says nothing to a person who cannot tell colours apart)', () => {
    expect(markProblem('red', '  ')).toBe('label')
    expect(markProblem('red', 'x'.repeat(17))).toBe('long')
    expect(markProblem('red', 'a\nb')).toBe('control')
    expect(markProblem('', '')).toBeNull()
    expect(markProblem('green', '한글 이름표')).toBeNull()
  })

  it('patches nothing when nothing changed, null to clear and the object to set', () => {
    const was = { color: 'red', label: 'PROD' } as const
    expect(markPatch(was, 'red', 'PROD ')).toEqual({})
    expect(markPatch(was, '', '')).toEqual({ display_mark: null })
    expect(markPatch(undefined, '', '')).toEqual({})
    expect(markPatch(was, 'amber', 'PROD')).toEqual({ display_mark: { color: 'amber', label: 'PROD' } })
    expect(markPatch(null, 'green', 'dev')).toEqual({ display_mark: { color: 'green', label: 'dev' } })
  })

  it('tells the chat only of a cluster that has a mark', () => {
    expect(markSummary(null)).toBeNull()
    expect(markSummary({ color: 'red', label: 'PROD' })).toContain('PROD')
  })

  it('has its colour pairs in the token pairs for the four colour modes: each colour as a band and a dot, and the label text', () => {
    const pairs = (JSON.parse(readFileSync(new URL('../../scripts/token-pairs.json', import.meta.url), 'utf8')) as { pairs: { id: string; fg: string; kind: string }[] }).pairs
    for (const [color, fg] of [['red', 'state-crit'], ['amber', 'state-warn'], ['green', 'state-ok'], ['gray', 'neutral']]) {
      for (const part of ['band', 'dot']) expect(pairs.find((p) => p.id === `cluster mark ${color} ${part}`)).toMatchObject({ fg, kind: 'nontext' })
    }
    expect(pairs.find((p) => p.id === 'cluster mark label')).toMatchObject({ fg: 'fg-neutral', kind: 'text' })
    expect(MARK_COLORS).toHaveLength(4)
  })
})
