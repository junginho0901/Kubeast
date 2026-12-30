// What a drawn panel shows, in words: a screen reader reads this in place of the canvas, and the panel's
// table view lists the same numbers.

import type { TFunction } from 'i18next'

import type { Frame } from '../queries'
import { displayParts, formatField, formattedText, mapValue, reduce, thresholdToken } from '../format'
import { formatTime } from '../zoneTime'
import { byThresholdsOf, fieldFor, type PanelResult, type SeriesField } from './common'
import { DEFAULT_STAT_THRESHOLDS } from './statLayout'
import { dataSpan, seriesRange, valueSet, type DataSpan } from './valueOptions'
import type { Panel } from '../model'

export interface SeriesRow {
  name: string
  token: string
  last: string
  min: string
  max: string
  mean: string
}

/** Each series' last, smallest, largest and mean value, in its unit. */
export function seriesRows(fields: SeriesField[], frames: Frame[]): SeriesRow[] {
  return frames.map((frame, i) => {
    const f = fields[i]
    const text = (calc: string) => formattedText(formatField(reduce(frame.values, calc), f))
    return { name: f?.name ?? frame.name, token: f?.token ?? 'neutral', last: text('lastNotNull'), min: text('min'), max: text('max'), mean: text('mean') }
  })
}

const STATE_KEYS: Record<string, string> = { 'state-ok': 'ok', 'state-warn': 'warn', 'state-crit': 'crit', 'state-info': 'info' }

/** The name of the threshold state a token stands for, as a sentence; empty for a token that is no state (a series colour). */
export function stateSentence(t: TFunction, token: string | undefined): string {
  const key = token ? STATE_KEYS[token] : undefined
  return key ? t('dashboards.chart.state', { state: t(`dashboards.chart.states.${key}`) }) : ''
}

const STATE_WORDS: Record<string, string> = { 'state-ok': 'ok', 'state-warn': 'warning', 'state-crit': 'critical', 'state-info': 'info' }

/**
 * What one stat tile is read as: the range it is coloured over (the field's Min and Max, else the smallest and largest
 * value of all the series), what it shows, and its state. The tile and the floating chat both take it from here.
 */
export function statReading(panel: Panel, field: SeriesField, frame: Frame, value: number | null, span: DataSpan) {
  const { min, max } = seriesRange(field, span)
  // a string expression's text stands where its value would
  // (the field's value mappings go over it as they go over a value: a text, a range of none, a regex)
  const mappedText = frame.text !== undefined ? mapValue(frame.text, field.mappings) : undefined
  const shown = frame.text !== undefined ? { prefix: '', text: mappedText?.text ?? frame.text, suffix: '', token: mappedText?.token } : displayParts(value, field, panel.fieldDefaults?.noValue)
  // a panel that names no thresholds takes the default's base step, green, as Grafana's does
  const thresholds = field.thresholds?.steps?.length ? field.thresholds : DEFAULT_STAT_THRESHOLDS
  const state = shown.token ?? (byThresholdsOf(panel) ? thresholdToken(value, thresholds, min, max) : undefined)
  return { min, max, shown, thresholds, state }
}

/**
 * How many of a stat panel's values stand in each threshold state, by the words the screen reader hears (ok, warning,
 * critical, info): the floating chat is told these, never a value. A series with no state is not counted, nor one
 * coloured only by the default threshold.
 */
export function statStates(panel: Panel, result: PanelResult): Record<string, number> {
  const set = valueSet(panel, result.frames)
  const span = dataSpan(set.frames)
  const out: Record<string, number> = {}
  set.entries.forEach(({ frame, value }, i) => {
    const field = fieldFor(panel, frame, i)
    const { shown, state } = statReading(panel, field, frame, value, span)
    // the green of a stat that names no thresholds is the screen's default, not a state anyone set
    if (!shown.token && !field.thresholds?.steps?.length) return
    const word = state ? STATE_WORDS[state] : undefined
    if (word) out[word] = (out[word] ?? 0) + 1
  })
  return out
}

/** A stat's hidden line: the smallest and largest value of its range (what the sparkline draws), then its state. */
export function statSummary(t: TFunction, field: SeriesField, values: (number | null)[], token: string | undefined, flow: boolean): string {
  const real = values.filter((v): v is number => v !== null && Number.isFinite(v))
  const text = (v: number) => formattedText(formatField(v, field))
  const range = flow && real.length > 1 ? t('dashboards.chart.range', { min: text(Math.min(...real)), max: text(Math.max(...real)) }) : ''
  return [range, stateSentence(t, token)].filter(Boolean).join(' ')
}

/** A gauge's or bar's hidden line: where the value sits between the scale's ends, in percent, then its state. */
export function scaleSummary(t: TFunction, field: SeriesField, value: number | null, min: number, max: number, token: string | undefined): string {
  const text = (v: number) => formattedText(formatField(v, field))
  const where = value === null || !Number.isFinite(value)
    ? ''
    : t('dashboards.chart.scale', { percent: Math.round(Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))), min: text(min), max: text(max) })
  return [where, stateSentence(t, token)].filter(Boolean).join(' ')
}

/** One sentence: how many series over which range, then the latest value of the first five. */
export function seriesSummary(t: TFunction, fields: SeriesField[], frames: Frame[], fromMs: number, toMs: number): string {
  const head = t('dashboards.chart.summary', { count: frames.length, from: formatTime(fromMs), to: formatTime(toMs) })
  if (frames.length === 0) return head
  const latest = seriesRows(fields, frames).slice(0, 5).map((r) => `${r.name} ${r.last}`).join('; ')
  return `${head} ${t('dashboards.chart.latest', { values: latest })}`
}
