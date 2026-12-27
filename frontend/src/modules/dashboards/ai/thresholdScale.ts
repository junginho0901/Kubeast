// A person says a threshold in percent while the values drawn are fractions of one: the screen, which has the values,
// writes the thresholds in the values' scale. The model is given none of them.
import type { ScreenAction } from './assist'

export interface DrawnRange { min: number; max: number }

const PERCENT_WORDS = /[%％]|percent|퍼센트|\d\s*프로(?![가-힣]{2})/i

export function asFractions(actions: ScreenAction[], { unit, range, words }: { unit: string; range?: DrawnRange; words: string }): { actions: ScreenAction[]; scaled: boolean } {
  const asked = actions.find((a) => a.id === 'set_unit')?.args.unit
  const drawn = typeof asked === 'string' ? asked : unit
  let scaled = false
  // nothing drawn, values past one, or a panel written in percent: the numbers stand as they are
  if (!range || range.min < 0 || range.max > 1 || drawn === 'percent' || (drawn !== 'percentunit' && !PERCENT_WORDS.test(words))) return { actions, scaled }
  const out = actions.map((a) => {
    if (a.id !== 'set_thresholds' || !Array.isArray(a.args.steps)) return a
    const steps = a.args.steps as { value?: unknown }[]
    const values = steps.map((s) => s.value).filter((v): v is number => typeof v === 'number')
    if (values.length === 0 || !values.every((v) => v > 1 && v <= 100)) return a
    scaled = true
    return { ...a, args: { ...a.args, steps: steps.map((s) => (typeof s.value === 'number' ? { ...s, value: s.value / 100 } : s)) } }
  })
  return { actions: out, scaled }
}

/** The lowest and highest value drawn; undefined when no number is. */
export function drawnRange(frames: { values: (number | null)[] }[]): DrawnRange | undefined {
  let min = Infinity
  let max = -Infinity
  for (const frame of frames) {
    for (const v of frame.values) {
      if (v === null || !Number.isFinite(v)) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return min <= max ? { min, max } : undefined
}
