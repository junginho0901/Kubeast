// A person says a threshold in percent while the panel is written in fractions of one. Only a panel whose unit says so
// has the numbers rewritten, and only those the words say as percentages; anything else that looks far from what is drawn is
// offered, never changed. The rewriting is done here: the model is not asked to convert the numbers.
import type { ScreenAction } from './assist'

export interface DrawnRange { min: number; max: number }

export interface Rescaled { actions: ScreenAction[]; from: number[]; to: number[] }

const SAID_PERCENT = /(\d+(?:\.\d+)?)\s*(?:[%％]|percent(?!ile)|퍼센트|프로(?![가-힣]{2}))/gi
// the units a value of 0 to 1 may be a fraction under: none chosen, or a plain number
const PLAIN_UNITS = new Set(['', 'none', 'short', 'percentunit'])
// how far above the highest value drawn every threshold stands before fractions are offered
const FAR = 10

type Step = { value?: unknown }

// 99.9 is 0.999, not 0.9990000000000001
const fraction = (v: number) => Number((v / 100).toPrecision(12))

const unitAfter = (actions: ScreenAction[], unit: string) => {
  const asked = actions.find((a) => a.id === 'set_unit')?.args.unit
  return typeof asked === 'string' ? asked : unit
}

const valuesOf = (action: ScreenAction) => (Array.isArray(action.args.steps) ? (action.args.steps as Step[]) : [])
  .map((s) => s.value).filter((v): v is number => typeof v === 'number')

const divided = (action: ScreenAction): ScreenAction => ({
  ...action, args: { ...action.args, steps: (action.args.steps as Step[]).map((s) => (typeof s.value === 'number' ? { ...s, value: fraction(s.value) } : s)) },
})

/** The answer's thresholds as fractions, where the unit is a fraction and every number is one the words say as a percentage. */
export function asFractions(actions: ScreenAction[], { unit, words }: { unit: string; words: string }): Rescaled {
  const out: Rescaled = { actions, from: [], to: [] }
  if (unitAfter(actions, unit) !== 'percentunit') return out
  const said = new Set([...words.matchAll(SAID_PERCENT)].map((m) => Number(m[1])))
  out.actions = actions.map((a) => {
    const values = a.id === 'set_thresholds' ? valuesOf(a) : []
    if (values.length === 0 || !values.every((v) => v > 0 && v <= 100 && said.has(v))) return a
    out.from = values
    out.to = values.map(fraction)
    return divided(a)
  })
  return out
}

/** The thresholds as fractions, to offer where every one stands far above values that are all of 0 to 1. Undefined otherwise,
 *  and where the answer changes a query: the values drawn are the old one's. */
export function offeredFractions(actions: ScreenAction[], { unit, range }: { unit: string; range?: DrawnRange }): { action: ScreenAction; from: number[]; to: number[]; max: number } | undefined {
  if (!range || range.min < 0 || range.max <= 0 || range.max > 1 || !PLAIN_UNITS.has(unitAfter(actions, unit)) || actions.some((a) => a.id === 'set_query' || a.id === 'set_expression')) return undefined
  const action = actions.find((a) => a.id === 'set_thresholds')
  const values = action ? valuesOf(action) : []
  if (!action || values.length === 0 || !values.every((v) => v > 1 && v <= 100 && v >= FAR * range.max)) return undefined
  return { action: divided(action), from: values, to: values.map(fraction), max: range.max }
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
