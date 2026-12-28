import { describe, expect, it } from 'vitest'

import type { ScreenAction } from './assist'
import { asFractions, drawnRange, offeredFractions } from './thresholdScale'

const steps = (...values: number[]): ScreenAction => ({ id: 'set_thresholds', args: { steps: [{ color: 'state-ok' }, ...values.map((value) => ({ value, color: 'state-warn' }))] } })
const valuesIn = (a: ScreenAction) => (a.args.steps as { value?: number }[]).slice(1).map((s) => s.value)
const written = (words: string, values: number[], unit = 'percentunit') => valuesIn(asFractions([steps(...values)], { unit, words }).actions[0])
const offered = (values: number[], range: { min: number; max: number } | undefined, unit = '', more: ScreenAction[] = []) =>
  offeredFractions([...more, steps(...values)], { unit, range })?.to

describe('thresholds said in percent on a panel of fractions', () => {
  it('are written as fractions, 1% among them, in either language', () => {
    expect(written('red above 1%', [1])).toEqual([0.01])
    expect(written('1%와 5%에서', [1, 5])).toEqual([0.01, 0.05])
    expect(written('0.5퍼센트와 80 percent', [0.5, 80])).toEqual([0.005, 0.8])
    expect(written('80프로를 넘으면', [80])).toEqual([0.8])
    expect(valuesIn(asFractions([{ id: 'set_unit', args: { unit: 'percentunit' } }, steps(70)], { unit: '', words: 'at 70%' }).actions[1])).toEqual([0.7])
  })
  it('are written without the tail of the division', () => {
    expect(written('green above 99.9%, red at 0.7%', [99.9, 0.7])).toEqual([0.999, 0.007])
    expect(offered([99.9], { min: 0, max: 0.05 })).toEqual([0.999])
  })
  it('stand where the unit is no fraction, the number is not said as a percentage, or it is one already', () => {
    for (const unit of ['', 's', 'percent', 'reqps']) expect(written('red above 80%', [80], unit)).toEqual([80])
    expect(written('99th percentile: red above 2s', [2])).toEqual([2])
    expect(written('the top 10% of pods: warn at 5', [5])).toEqual([5])
    expect(written('red above 80%', [0.8])).toEqual([0.8])
    expect(written('between 1 and 5%', [1, 5])).toEqual([1, 5])
    expect(written('3 프로젝트 넘으면', [3])).toEqual([3])
  })
})

describe('fractions offered over values of 0 to 1', () => {
  it('only where every threshold stands far above what is drawn', () => {
    expect(offered([80, 90], { min: 0, max: 0.05 })).toEqual([0.8, 0.9])
    expect(offered([2], { min: 0.1, max: 0.6 }, 's')).toBeUndefined()
    expect(offered([5], { min: 0, max: 0 })).toBeUndefined()
    expect(offered([5], { min: 0.1, max: 0.6 }, 'reqps')).toBeUndefined()
    expect(offered([8], { min: 0, max: 0.9 })).toBeUndefined()
    expect(offered([80], { min: 0, max: 0.9 })).toEqual([0.8])
    expect(offered([80], { min: 0, max: 40 })).toBeUndefined()
    expect(offered([80], undefined)).toBeUndefined()
    expect(offered([80], { min: 0, max: 0.05 }, 'percent')).toBeUndefined()
    expect(offered([80], { min: 0, max: 0.05 }, '', [{ id: 'set_query', args: {} }])).toBeUndefined()
    expect(offered([80], { min: 0, max: 0.05 }, '', [{ id: 'set_expression', args: {} }])).toBeUndefined()
  })
  it('reads the range of what is drawn', () => {
    expect(drawnRange([{ values: [null, 0.2, 0.9] }, { values: [0.1] }])).toEqual({ min: 0.1, max: 0.9 })
    expect(drawnRange([{ values: [null] }])).toBeUndefined()
  })
})
