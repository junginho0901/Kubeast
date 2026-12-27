import { describe, expect, it } from 'vitest'

import type { ScreenAction } from './assist'
import { asFractions, drawnRange } from './thresholdScale'

const steps = (...values: number[]): ScreenAction => ({ id: 'set_thresholds', args: { steps: [{ color: 'state-ok' }, ...values.map((value) => ({ value, color: 'state-warn' }))] } })
const written = (words: string, over: { unit?: string; range?: { min: number; max: number }; values?: number[]; before?: ScreenAction[] } = {}) => {
  const got = asFractions([...(over.before ?? []), steps(...(over.values ?? [70, 90]))], { unit: over.unit ?? '', range: 'range' in over ? over.range : { min: 0.1, max: 0.6 }, words })
  return { scaled: got.scaled, values: (got.actions[got.actions.length - 1].args.steps as { value?: number }[]).slice(1).map((s) => s.value) }
}

describe('thresholds said in percent over fractions', () => {
  it('are written as fractions for percent words in both languages, and for a panel of fractions', () => {
    for (const words of ['warn at 70%', '70퍼센트에서 경고', '70프로 넘으면', 'warn above 70 percent']) expect(written(words)).toEqual({ scaled: true, values: [0.7, 0.9] })
    expect(written('warn at 70', { unit: 'percentunit' }).scaled).toBe(true)
    expect(written('warn at 70', { before: [{ id: 'set_unit', args: { unit: 'percentunit' } }] }).scaled).toBe(true)
  })
  it('stand where nothing says they are percentages of one', () => {
    expect(written('warn at 70').scaled).toBe(false)
    expect(written('warn at 70%', { range: { min: 0, max: 40 } }).scaled).toBe(false)
    expect(written('warn at 70%', { range: undefined }).scaled).toBe(false)
    expect(written('warn at 70%', { unit: 'percent' }).scaled).toBe(false)
    expect(written('warn at 0.7%', { values: [0.7] }).scaled).toBe(false)
    expect(written('warn at 150%', { values: [70, 150] }).scaled).toBe(false)
  })
  it('reads the range of what is drawn', () => {
    expect(drawnRange([{ values: [null, 0.2, 0.9] }, { values: [0.1] }])).toEqual({ min: 0.1, max: 0.9 })
    expect(drawnRange([{ values: [null] }])).toBeUndefined()
  })
})
