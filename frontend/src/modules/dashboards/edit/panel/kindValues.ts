// The options of the four distribution kinds (heatmap, histogram, bar chart, pie chart) as the editor's controls read and
// write them in the panel's options JSON, under Grafana's names so a classic dashboard's panel opens with its choices set.

export const OPTION_KINDS = ['heatmap', 'histogram', 'barchart', 'piechart'] as const
export type OptionKind = typeof OPTION_KINDS[number]

export const hasKindOptions = (kind: string): kind is OptionKind => (OPTION_KINDS as readonly string[]).includes(kind)

type Bag = Record<string, unknown>

/** The options JSON of the form as an object; null when it is not a JSON object (the controls then wait for the text to be fixed). */
export function parseOptions(text: string): Bag | null {
  if (!text.trim()) return {}
  try {
    const o = JSON.parse(text)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Bag) : null
  } catch {
    return null
  }
}

/** The value at a dotted path ("rowsFrame.layout"), undefined where a step is missing. */
export function getAt(bag: Bag, path: string): unknown {
  let at: unknown = bag
  for (const step of path.split('.')) {
    if (!at || typeof at !== 'object') return undefined
    at = (at as Bag)[step]
  }
  return at
}

/** The options with the value at a dotted path set, or taken out (undefined) with the object it leaves empty; the text as the form holds it. */
export function setAt(bag: Bag, path: string, value: unknown): string {
  const steps = path.split('.')
  const next: Bag = { ...bag }
  const walk = (node: Bag, i: number): Bag => {
    const key = steps[i]
    const out: Bag = { ...node }
    if (i === steps.length - 1) {
      if (value === undefined) delete out[key]
      else out[key] = value
    } else {
      const child = walk(typeof node[key] === 'object' && node[key] && !Array.isArray(node[key]) ? (node[key] as Bag) : {}, i + 1)
      if (Object.keys(child).length === 0) delete out[key]
      else out[key] = child
    }
    return out
  }
  const result = walk(next, 0)
  return Object.keys(result).length > 0 ? JSON.stringify(result, null, 2) : ''
}

/** A pie's displayLabels with one label switched on or off, in Grafana's order. */
export function withLabel(bag: Bag, label: 'name' | 'value' | 'percent', on: boolean): string[] {
  const now = Array.isArray(bag.displayLabels) ? (bag.displayLabels as unknown[]).filter((x): x is string => typeof x === 'string') : []
  const set = new Set(now)
  if (on) set.add(label)
  else set.delete(label)
  return ['name', 'value', 'percent'].filter((x) => set.has(x))
}
