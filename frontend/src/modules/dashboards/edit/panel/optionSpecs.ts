// The options of the panel kinds added in 0.9.0 that are chosen and not typed: each is a switch, a choice of a few or the
// pick of one of the panel's series, written into the panel's options under the names Grafana gives them, so a dashboard
// exported to Grafana keeps them and one imported from Grafana shows them chosen.

import { nameOf } from '../../panels/xy'

type Opts = Record<string, unknown>

export interface Pick {
  value: string
  // dashboards.edit.kindopt.c.<key> and <key>Hint
  key: string
}

export type OptionSpec =
  | { id: string; type: 'toggle'; get: (o: Opts) => boolean; set: (o: Opts, on: boolean) => Opts }
  | { id: string; type: 'choice'; choices: Pick[]; get: (o: Opts) => string; set: (o: Opts, value: string) => Opts }
  // one of the panel's series by name; '' leaves it to the panel
  | { id: string; type: 'series'; role: string; get: (o: Opts) => string; set: (o: Opts, name: string) => Opts }

const without = (o: Opts, key: string): Opts => {
  const rest = { ...o }
  delete rest[key]
  return rest
}

const flag = (key: string, fallback: boolean) => ({
  get: (o: Opts) => (typeof o[key] === 'boolean' ? (o[key] as boolean) : fallback),
  set: (o: Opts, on: boolean): Opts => ({ ...o, [key]: on }),
})

const text = (key: string, fallback: string) => ({
  get: (o: Opts) => (typeof o[key] === 'string' ? (o[key] as string) : fallback),
  set: (o: Opts, v: string): Opts => ({ ...o, [key]: v }),
})

// a number kept as a number in the options and chosen as its text
const amount = (key: string, fallback: number) => ({
  get: (o: Opts) => String(typeof o[key] === 'number' ? o[key] : fallback),
  set: (o: Opts, v: string): Opts => ({ ...o, [key]: Number(v) }),
})

const named = (key: string) => ({
  get: (o: Opts) => (typeof o[key] === 'string' ? (o[key] as string) : ''),
  set: (o: Opts, v: string): Opts => (v ? { ...o, [key]: v } : without(o, key)),
})

const legend = (): OptionSpec => ({
  id: 'legend', type: 'toggle',
  get: (o) => (o.legend as { showLegend?: boolean } | undefined)?.showLegend !== false,
  set: (o, on) => ({ ...o, legend: { ...((o.legend ?? {}) as Opts), showLegend: on, displayMode: on ? 'list' : 'hidden' } }),
})

const SHOW: Pick[] = [{ value: 'auto', key: 'auto' }, { value: 'always', key: 'always' }, { value: 'never', key: 'never' }]
const HEIGHT: Pick[] = [{ value: '0.5', key: 'h50' }, { value: '0.7', key: 'h70' }, { value: '0.9', key: 'h90' }, { value: '1', key: 'h100' }]
const WIDTH: Pick[] = [{ value: '0.5', key: 'w50' }, { value: '0.8', key: 'w80' }, { value: '0.9', key: 'w90' }, { value: '1', key: 'w100' }]
const ALIGN: Pick[] = [{ value: 'left', key: 'left' }, { value: 'center', key: 'center' }, { value: 'right', key: 'right' }]

// a candlestick names the series of a role as Grafana's field map does: options.fields.<role>
const roleField = (role: string) => ({
  get: (o: Opts) => {
    const v = ((o.fields ?? {}) as Opts)[role]
    return typeof v === 'string' ? v : ''
  },
  set: (o: Opts, v: string): Opts => {
    const fields = { ...((o.fields ?? {}) as Opts) }
    if (v) fields[role] = v
    else delete fields[role]
    return Object.keys(fields).length > 0 ? { ...o, fields } : without(o, 'fields')
  },
})

const XY_FRAME = { matcher: { id: 'byIndex', options: 0 } }
const XY_Y = { matcher: { id: 'byType', options: 'number' } }

// an XY chart names its x series as Grafana's manual mapping does (Grafana 11.1 and later): series[0].x = {matcher: {id: 'byName', options}};
// the frame and y matchers beside it stay as they were, and an x written as plain text by an older Kubeast is read too
// one dimension of the first manual series (x, size, color), written as Grafana's manual mapping does
const xyDim = (key: 'x' | 'size' | 'color') => ({
  get: (o: Opts) => nameOf((Array.isArray(o.series) ? (o.series[0] as Opts | undefined) : undefined)?.[key]) ?? '',
  set: (o: Opts, name: string): Opts => {
    const rest = Array.isArray(o.series) ? o.series.slice(1) : []
    const first = { ...(((Array.isArray(o.series) ? o.series[0] : undefined) ?? {}) as Opts) }
    if (name) {
      first[key] = { matcher: { id: 'byName', options: name } }
      // Grafana drops a manual series without a frame and a y matcher (xychart/utils.ts): the first frame, every other number field
      first.frame ??= XY_FRAME
      first.y ??= XY_Y
    } else {
      delete first[key]
      // blank = Auto: with no x, size or colour left, take away the frame and y written beside them, unless they are ones a Grafana import kept
      if (first.x === undefined && first.size === undefined && first.color === undefined) {
        if (JSON.stringify(first.frame) === JSON.stringify(XY_FRAME)) delete first.frame
        if (JSON.stringify(first.y) === JSON.stringify(XY_Y)) delete first.y
      }
    }
    const series = name || Object.keys(first).length > 0 ? [first, ...rest] : rest
    return series.length > 0 ? { ...o, mapping: 'manual', series } : without(without(o, 'series'), 'mapping')
  },
})

export const KIND_OPTIONS: Record<string, OptionSpec[]> = {
  'state-timeline': [
    { id: 'mergeValues', type: 'toggle', ...flag('mergeValues', true) },
    { id: 'showValue', type: 'choice', choices: SHOW, ...text('showValue', 'auto') },
    { id: 'alignValue', type: 'choice', choices: ALIGN, ...text('alignValue', 'left') },
    { id: 'rowHeight', type: 'choice', choices: HEIGHT, ...amount('rowHeight', 0.9) },
    legend(),
  ],
  'status-history': [
    { id: 'showValue', type: 'choice', choices: SHOW, ...text('showValue', 'auto') },
    { id: 'rowHeight', type: 'choice', choices: HEIGHT, ...amount('rowHeight', 0.9) },
    { id: 'colWidth', type: 'choice', choices: WIDTH, ...amount('colWidth', 0.9) },
    legend(),
  ],
  trend: [{ id: 'xField', type: 'series', role: 'xField', ...named('xField') }],
  xychart: [
    { id: 'xField', type: 'series', role: 'xField', ...xyDim('x') },
    { id: 'sizeField', type: 'series', role: 'sizeField', ...xyDim('size') },
    { id: 'colorField', type: 'series', role: 'colorField', ...xyDim('color') },
  ],
  candlestick: [
    {
      id: 'mode', type: 'choice', ...text('mode', 'candles+volume'),
      choices: [{ value: 'candles+volume', key: 'candlesVolume' }, { value: 'candles', key: 'candles' }, { value: 'volume', key: 'volume' }],
    },
    { id: 'candleStyle', type: 'choice', ...text('candleStyle', 'candles'), choices: [{ value: 'candles', key: 'body' }, { value: 'ohlcbars', key: 'bars' }] },
    { id: 'colorStrategy', type: 'choice', ...text('colorStrategy', 'open-close'), choices: [{ value: 'open-close', key: 'openClose' }, { value: 'close-close', key: 'closeClose' }] },
    ...(['open', 'high', 'low', 'close', 'volume'] as const).map((r): OptionSpec => ({ id: r, type: 'series', role: r, ...roleField(r) })),
    { id: 'includeAllFields', type: 'toggle', ...flag('includeAllFields', false) },
  ],
}

/**
 * The choices the pane shows for the options as they stand. A candlestick shows the fields its mode draws, as Grafana's
 * editor does: the Volume mode has no High and Low field and no candle style, the Candles mode no Volume field.
 */
export function visibleSpecs(kind: string, o: Opts): OptionSpec[] {
  const specs = KIND_OPTIONS[kind] ?? []
  if (kind !== 'candlestick') return specs
  const mode = typeof o.mode === 'string' ? o.mode : 'candles+volume'
  return specs.filter((s) => {
    if (mode === 'volume') return !['high', 'low', 'candleStyle', 'includeAllFields'].includes(s.id)
    if (mode === 'candles') return s.id !== 'volume'
    return true
  })
}

/** Whether a kind has options of its own in the editor's pane. */
export const hasKindOptions = (kind: string): boolean => kind in KIND_OPTIONS

/** The options text of the form as an object: null when it is not a JSON object (the editor then leaves the choices off). */
export function readOptions(text: string): Opts | null {
  if (!text.trim()) return {}
  try {
    const o = JSON.parse(text)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Opts) : null
  } catch {
    return null
  }
}

export function writeOptions(o: Opts): string {
  return Object.keys(o).length > 0 ? JSON.stringify(o, null, 2) : ''
}
