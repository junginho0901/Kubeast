// The options of each panel kind that the editor has a control for, as one table: where the value lives in the panel
// (its options, or the draw settings of a Grafana time series kept in ext), what it may be, and what it stands for
// when nothing is written. One table drives the controls, the write back and the S4 options list
// (S4-OPTIONS.md), so a control and the drawing that reads it cannot drift apart.

import type { PanelForm } from '../draft'

export type OptionKind =
  | 'timeseries' | 'stat' | 'gauge' | 'bargauge' | 'table' | 'logs' | 'traces'
  | 'barchart' | 'histogram' | 'piechart' | 'heatmap' | 'trend' | 'xychart' | 'candlestick' | 'state-timeline' | 'status-history' | 'text'

// options: the panel's `options`; custom: `ext['fieldConfig.defaults.custom']` (a time series' and a table's draw settings);
// ext: a key of the panel's ext that Kubeast owns (EXT_OPTION_KEYS), the first step of the path
export type OptionHome = 'options' | 'custom' | 'ext'

/** The panel ext keys the option table writes; the form holds them in `extra`. */
export const EXT_OPTION_KEYS = ['kubeast.tooltip', 'kubeast.annotations', 'descriptionAsSubtitle', 'fieldConfig.defaults.color'] as const

// calcs: several calculations (a legend's columns); calc1: one, kept as the one-item list Grafana writes
// names: a list of names typed as one comma-separated text (a table's columns)
// tri: a key that is absent, false or true, each its own choice (the choices are the three in that order: absent, false, true)
export type OptionType = 'choice' | 'bool' | 'number' | 'text' | 'calcs' | 'calc1' | 'nullsGap' | 'names' | 'tri'

/** The calculations a value column, a footer and a stat can reduce a series by. */
export const CALCS = ['lastNotNull', 'last', 'first', 'min', 'max', 'mean', 'sum', 'count'] as const

export type OptionWhen = { id: string; is: Array<string | boolean> } | { home: OptionHome; path: string[]; is: unknown[]; dflt: unknown }

export interface OptionDef {
  id: string
  kinds: OptionKind[]
  home: OptionHome
  path: string[]
  type: OptionType
  // a choice's values in the order shown
  choices?: string[]
  // a choice Grafana writes as a number: the number each choice is stored as
  codes?: Record<string, number>
  // what the drawing does while nothing is written: shown dimmed, and written as nothing when chosen again
  fallback: string | number | boolean
  // a number's range
  min?: number
  max?: number
  // the section it is listed under
  /** The value may be written as an object holding it under `fixed` (an XY chart's point size). */
  fixedIn?: boolean
  group: 'legend' | 'tooltip' | 'draw' | 'axis' | 'thresholds' | 'value' | 'display' | 'columns' | 'lines'
  // the control is there only while another option stands at one of these values (what the other option shows, so its default counts),
  // or while a key the table has no control for (one of the pane's own switches) holds one of them (`dflt` where nothing is written)
  alsoRead?: { home: OptionHome; path: string[] }
  // (a list of them: every one must hold)
  when?: OptionWhen | OptionWhen[]
}

export const CUSTOM_KEY = 'fieldConfig.defaults.custom'

const DRAWN: OptionKind[] = ['timeseries']
// the kinds whose legend is the shared one (legendLayout.ts): a bottom legend, with value columns
const LEGENDED: OptionKind[] = ['barchart', 'histogram', 'trend', 'xychart', 'candlestick']
// a pie chart's legend is the same one with no value columns and on the right unless placed
const LEGEND_KINDS: OptionKind[] = [...DRAWN, ...LEGENDED, 'piechart']
// a trend chart draws its lines, fills and axes by the time series' rules (trendLook.ts)
const TRENDED: OptionKind[] = [...DRAWN, 'trend']

export const OPTION_DEFS: OptionDef[] = [
  // a pie chart has its own switch for this one among the pie options
  { id: 'legend.show', kinds: [...DRAWN, ...LEGENDED], home: 'options', path: ['legend', 'showLegend'], type: 'bool', fallback: true, group: 'legend' },
  { id: 'legend.mode', kinds: [...LEGEND_KINDS, 'bargauge'], home: 'options', path: ['legend', 'displayMode'], type: 'choice', choices: ['list', 'table'], fallback: 'list', group: 'legend' },
  { id: 'legend.placement', kinds: [...DRAWN, ...LEGENDED], home: 'options', path: ['legend', 'placement'], type: 'choice', choices: ['bottom', 'right'], fallback: 'bottom', group: 'legend' },
  { id: 'pie.legendPlacement', kinds: ['piechart'], home: 'options', path: ['legend', 'placement'], type: 'choice', choices: ['bottom', 'right'], fallback: 'right', group: 'legend' },
  { id: 'legend.calcs', kinds: [...DRAWN, ...LEGENDED], home: 'options', path: ['legend', 'calcs'], type: 'calcs', choices: ['last', 'min', 'max', 'mean', 'sum'], fallback: '', group: 'legend' },
  // a column to sort the legend table by before anyone clicks, by a calculation's name ("max") or Grafana's head ("Last *")
  { id: 'legend.sortBy', kinds: [...DRAWN, ...LEGENDED], home: 'options', path: ['legend', 'sortBy'], type: 'text', fallback: '', group: 'legend' },
  { id: 'legend.sortDesc', kinds: [...DRAWN, ...LEGENDED], home: 'options', path: ['legend', 'sortDesc'], type: 'bool', fallback: false, group: 'legend' },
  // a number is px, a text is a CSS width such as "20%"
  { id: 'legend.width', kinds: [...LEGEND_KINDS, 'bargauge'], home: 'options', path: ['legend', 'width'], type: 'text', fallback: '', group: 'legend' },
  { id: 'legend.limit', kinds: [...LEGEND_KINDS, 'bargauge'], home: 'options', path: ['legend', 'limit'], type: 'number', min: 1, max: 1000, fallback: '', group: 'legend' },
  { id: 'legend.overflow', kinds: [...LEGEND_KINDS, 'bargauge'], home: 'options', path: ['legend', 'overflow'], type: 'choice', choices: ['truncate', 'wrap'], fallback: 'truncate', group: 'legend' },
  // Grafana's bar gauge hides the legend until it is switched on, and puts it at the bottom
  { id: 'bargauge.legendShow', kinds: ['bargauge'], home: 'options', path: ['legend', 'showLegend'], type: 'bool', fallback: false, group: 'legend' },
  { id: 'bargauge.legendPlacement', kinds: ['bargauge'], home: 'options', path: ['legend', 'placement'], type: 'choice', choices: ['bottom', 'right'], fallback: 'bottom', group: 'legend' },
  { id: 'bargauge.legendValues', kinds: ['bargauge'], home: 'options', path: ['legend', 'values'], type: 'calcs', choices: ['value', 'percent'], fallback: '', group: 'legend' },
  { id: 'tooltip.mode', kinds: [...TRENDED, 'xychart'], home: 'options', path: ['tooltip', 'mode'], type: 'choice', choices: ['multi', 'single', 'none'], fallback: 'multi', group: 'tooltip' },
  { id: 'tooltip.sort', kinds: DRAWN, home: 'options', path: ['tooltip', 'sort'], type: 'choice', choices: ['desc', 'asc', 'none'], fallback: 'desc', group: 'tooltip' },
  { id: 'tooltip.hideZeros', kinds: DRAWN, home: 'options', path: ['tooltip', 'hideZeros'], type: 'bool', fallback: false, group: 'tooltip' },
  { id: 'draw.style', kinds: DRAWN, home: 'custom', path: ['drawStyle'], type: 'choice', choices: ['line', 'bars', 'points'], fallback: 'line', group: 'draw' },
  { id: 'draw.interpolation', kinds: TRENDED, home: 'custom', path: ['lineInterpolation'], type: 'choice', choices: ['linear', 'smooth', 'stepBefore', 'stepAfter'], fallback: 'linear', group: 'draw' },
  { id: 'draw.lineWidth', kinds: TRENDED, home: 'custom', path: ['lineWidth'], type: 'number', min: 1.5, max: 2, fallback: 1.5, group: 'draw' },
  { id: 'draw.fill', kinds: TRENDED, home: 'custom', path: ['fillOpacity'], type: 'number', min: 0, max: 100, fallback: 0, group: 'draw' },
  { id: 'draw.points', kinds: DRAWN, home: 'custom', path: ['showPoints'], type: 'choice', choices: ['auto', 'always', 'never'], fallback: 'auto', group: 'draw' },
  { id: 'draw.pointSize', kinds: TRENDED, home: 'custom', path: ['pointSize'], type: 'number', min: 1, max: 40, fallback: 5, group: 'draw' },
  { id: 'draw.lineStyle', kinds: [...TRENDED, 'xychart'], home: 'custom', path: ['lineStyle', 'fill'], type: 'choice', choices: ['solid', 'dash', 'dot'], fallback: 'solid', group: 'draw' },
  { id: 'draw.barAlign', kinds: DRAWN, home: 'custom', path: ['barAlignment'], type: 'choice', choices: ['before', 'center', 'after'], codes: { before: -1, center: 0, after: 1 }, fallback: 'center', group: 'draw' },
  { id: 'draw.showValues', kinds: DRAWN, home: 'custom', path: ['showValues'], type: 'bool', fallback: false, group: 'draw' },
  { id: 'draw.fillBelowTo', kinds: DRAWN, home: 'custom', path: ['fillBelowTo'], type: 'text', fallback: '', group: 'draw' },
  { id: 'draw.partial', kinds: DRAWN, home: 'options', path: ['showPartialData'], type: 'bool', fallback: true, group: 'draw' },
  { id: 'draw.stack', kinds: TRENDED, home: 'custom', path: ['stacking', 'mode'], type: 'choice', choices: ['none', 'normal', 'percent'], fallback: 'none', group: 'draw' },
  // the histogram reads custom.stacking.mode first and, where that is not written, options.stacking (as the bar chart keeps it): the control shows either and writes the first, taking the second out
  { id: 'hist.stack', kinds: ['histogram'], home: 'custom', path: ['stacking', 'mode'], type: 'choice', choices: ['none', 'normal', 'percent'], fallback: 'none', group: 'draw', alsoRead: { home: 'options', path: ['stacking'] } },
  { id: 'draw.nulls', kinds: [...TRENDED, 'state-timeline'], home: 'custom', path: ['spanNulls'], type: 'nullsGap', fallback: false, group: 'draw' },
  { id: 'draw.thresholds', kinds: DRAWN, home: 'custom', path: ['thresholdsStyle', 'mode'], type: 'choice', choices: ['off', 'line', 'area', 'line+area'], fallback: 'off', group: 'thresholds' },
  // Kubeast's own switches: without the key the panel draws as before
  { id: 'draw.thresholdLine', kinds: ['timeseries', 'trend'], home: 'options', path: ['kubeast.draw', 'thresholdLine'], type: 'choice', choices: ['dashed', 'solid'], fallback: 'dashed', group: 'thresholds' },
  { id: 'draw.axisText', kinds: ['timeseries', 'trend'], home: 'options', path: ['kubeast.draw', 'axisText'], type: 'choice', choices: ['number', 'mapped'], fallback: 'number', group: 'draw' },
  { id: 'axis.scale', kinds: [...TRENDED, 'barchart'], home: 'custom', path: ['scaleDistribution', 'type'], type: 'choice', choices: ['linear', 'log', 'symlog'], fallback: 'linear', group: 'axis' },
  { id: 'axis.logBase', kinds: [...TRENDED, 'barchart'], home: 'custom', path: ['scaleDistribution', 'log'], type: 'choice', choices: ['10', '2'], codes: { 10: 10, 2: 2 }, fallback: '10', group: 'axis', when: { id: 'axis.scale', is: ['log'] } },
  { id: 'axis.linearThreshold', kinds: [...TRENDED, 'barchart'], home: 'custom', path: ['scaleDistribution', 'linearThreshold'], type: 'number', min: 0.000001, fallback: 1, group: 'axis', when: { id: 'axis.scale', is: ['symlog'] } },
  // a fixed width of the axis in px, its grid lines (on unless off), its border line and the colour of its text
  { id: 'axis.width', kinds: [...TRENDED, 'barchart'], home: 'custom', path: ['axisWidth'], type: 'number', min: 1, max: 1000, fallback: '', group: 'axis' },
  { id: 'axis.gridShow', kinds: TRENDED, home: 'custom', path: ['axisGridShow'], type: 'bool', fallback: true, group: 'axis' },
  { id: 'axis.borderShow', kinds: TRENDED, home: 'custom', path: ['axisBorderShow'], type: 'bool', fallback: false, group: 'axis' },
  { id: 'axis.colorMode', kinds: TRENDED, home: 'custom', path: ['axisColorMode'], type: 'choice', choices: ['text', 'series'], fallback: 'text', group: 'axis' },
  // a bar's share of the room one sample has (0 to 1)
  { id: 'draw.barWidth', kinds: DRAWN, home: 'custom', path: ['barWidthFactor'], type: 'number', min: 0.05, max: 1, fallback: 0.6, group: 'draw', when: { id: 'draw.style', is: ['bars'] } },
  { id: 'draw.stackGroup', kinds: TRENDED, home: 'custom', path: ['stacking', 'group'], type: 'text', fallback: 'A', group: 'draw', when: { id: 'draw.stack', is: ['normal', 'percent'] } },
  // the tooltip's size, and the totals Kubeast adds to it
  { id: 'tooltip.maxWidth', kinds: DRAWN, home: 'options', path: ['tooltip', 'maxWidth'], type: 'number', min: 1, max: 4000, fallback: '', group: 'tooltip' },
  { id: 'tooltip.maxHeight', kinds: DRAWN, home: 'options', path: ['tooltip', 'maxHeight'], type: 'number', min: 1, max: 4000, fallback: '', group: 'tooltip' },
  { id: 'tooltip.showTotal', kinds: DRAWN, home: 'ext', path: ['kubeast.tooltip', 'showTotal'], type: 'bool', fallback: false, group: 'tooltip' },
  { id: 'tooltip.showPercent', kinds: DRAWN, home: 'ext', path: ['kubeast.tooltip', 'showPercent'], type: 'bool', fallback: false, group: 'tooltip' },
  { id: 'tooltip.sharedMode', kinds: DRAWN, home: 'ext', path: ['kubeast.tooltip', 'sharedMode'], type: 'choice', choices: ['all', 'filtered'], fallback: 'all', group: 'tooltip' },
  // what the distribution kinds' tooltip says (a heatmap's can draw the column's histogram and the colour scale)
  { id: 'dist.tooltipMode', kinds: ['barchart', 'histogram', 'piechart', 'heatmap', 'candlestick'], home: 'options', path: ['tooltip', 'mode'], type: 'choice', choices: ['single', 'multi', 'none'], fallback: 'single', group: 'tooltip' },
  { id: 'dist.tooltipSort', kinds: ['barchart', 'piechart'], home: 'options', path: ['tooltip', 'sort'], type: 'choice', choices: ['none', 'desc', 'asc'], fallback: 'none', group: 'tooltip' },
  { id: 'dist.hideZeros', kinds: ['barchart', 'piechart'], home: 'options', path: ['tooltip', 'hideZeros'], type: 'bool', fallback: false, group: 'tooltip' },
  { id: 'heat.tooltipWidth', kinds: ['heatmap'], home: 'options', path: ['tooltip', 'maxWidth'], type: 'number', min: 1, max: 2000, fallback: '', group: 'tooltip' },
  { id: 'heat.tooltipHeight', kinds: ['heatmap'], home: 'options', path: ['tooltip', 'maxHeight'], type: 'number', min: 1, max: 2000, fallback: '', group: 'tooltip' },
  { id: 'heat.tooltipHistogram', kinds: ['heatmap'], home: 'options', path: ['tooltip', 'yHistogram'], type: 'bool', fallback: false, group: 'tooltip' },
  { id: 'heat.tooltipScale', kinds: ['heatmap'], home: 'options', path: ['tooltip', 'showColorScale'], type: 'bool', fallback: false, group: 'tooltip' },
  // XY chart: how a point and its line are drawn (fieldConfig.defaults.custom)
  { id: 'xy.show', kinds: ['xychart'], home: 'custom', path: ['show'], type: 'choice', choices: ['points', 'lines', 'points+lines'], fallback: 'points', group: 'draw' },
  { id: 'xy.pointShape', kinds: ['xychart'], home: 'custom', path: ['pointShape'], type: 'choice', choices: ['circle', 'square'], fallback: 'circle', group: 'draw' },
  { id: 'xy.pointSize', kinds: ['xychart'], home: 'custom', path: ['pointSize'], type: 'number', min: 3, max: 16, fallback: 6, group: 'draw', fixedIn: true },
  { id: 'xy.pointStrokeWidth', kinds: ['xychart'], home: 'custom', path: ['pointStrokeWidth'], type: 'number', min: 0, max: 6, fallback: 0, group: 'draw' },
  { id: 'xy.lineWidth', kinds: ['xychart'], home: 'custom', path: ['lineWidth'], type: 'number', min: 0.5, max: 8, fallback: 1.5, group: 'draw' },
  { id: 'xy.fill', kinds: ['xychart'], home: 'custom', path: ['fillOpacity'], type: 'number', min: 0, max: 100, fallback: 100, group: 'draw' },
  // state timeline and status history: the fill under the words and the outline (what a state is drawn with is held to what stays readable)
  { id: 'state.fill', kinds: ['state-timeline', 'status-history'], home: 'custom', path: ['fillOpacity'], type: 'number', min: 10, max: 40, fallback: 40, group: 'draw' },
  { id: 'state.lineWidth', kinds: ['state-timeline', 'status-history'], home: 'custom', path: ['lineWidth'], type: 'number', min: 1, max: 2, fallback: 1, group: 'draw' },
  { id: 'state.cells', kinds: ['status-history'], home: 'options', path: ['kubeast.draw', 'cells'], type: 'choice', choices: ['capped', 'width'], fallback: 'capped', group: 'display' },
  { id: 'state.perPage', kinds: ['state-timeline', 'status-history'], home: 'options', path: ['perPage'], type: 'number', min: 1, max: 50, fallback: 20, group: 'display' },
  // bar chart and histogram: the outline, the fill (none keeps a solid bar) and the value transform
  { id: 'bar.lineWidth', kinds: ['barchart'], home: 'custom', path: ['lineWidth'], type: 'number', min: 0, max: 10, fallback: '', group: 'draw' },
  { id: 'bar.fill', kinds: ['barchart'], home: 'custom', path: ['fillOpacity'], type: 'number', min: 0, max: 100, fallback: '', group: 'draw' },
  { id: 'bar.transform', kinds: ['barchart'], home: 'custom', path: ['transform'], type: 'choice', choices: ['none', 'negative-Y', 'constant'], fallback: 'none', group: 'draw' },
  { id: 'hist.lineWidth', kinds: ['histogram'], home: 'custom', path: ['lineWidth'], type: 'number', min: 0, max: 10, fallback: '', group: 'draw' },
  { id: 'hist.fill', kinds: ['histogram'], home: 'custom', path: ['fillOpacity'], type: 'number', min: 0, max: 100, fallback: '', group: 'draw' },
  // the colour of a time series' line under a scheme that runs along the value: of its last, lowest or highest value; the colours group of the pane holds it (no `kinds`: the group of its kind does not list it)
  { id: 'colour.seriesBy', kinds: [], home: 'ext', path: ['fieldConfig.defaults.color', 'seriesBy'], type: 'choice', choices: ['last', 'min', 'max'], fallback: 'last', group: 'display' },
  // the dashboard's annotation marks a time series draws: none, only some layers, or all but some
  { id: 'annot.hidden', kinds: ['timeseries'], home: 'ext', path: ['kubeast.annotations', 'hidden'], type: 'bool', fallback: false, group: 'display' },
  { id: 'annot.layers', kinds: ['timeseries'], home: 'ext', path: ['kubeast.annotations', 'layers'], type: 'calcs', choices: ['rollout', 'warning', 'event', 'query', 'note'], fallback: '', group: 'display', when: { id: 'annot.hidden', is: [false] } },
  { id: 'annot.exclude', kinds: ['timeseries'], home: 'ext', path: ['kubeast.annotations', 'exclude'], type: 'calcs', choices: ['rollout', 'warning', 'event', 'query', 'note'], fallback: '', group: 'display', when: { id: 'annot.hidden', is: [false] } },
  // the description written under the title instead of behind an icon (every kind; the pane's first group holds the switch, so it has no `kinds`)
  { id: 'panel.subtitle', kinds: [], home: 'ext', path: ['descriptionAsSubtitle'], type: 'bool', fallback: false, group: 'display' },
  { id: 'bar.tickMax', kinds: ['barchart'], home: 'options', path: ['xTickLabelMaxLength'], type: 'number', min: 1, max: 1000, fallback: '', group: 'axis' },
  { id: 'bar.tickSpacing', kinds: ['barchart'], home: 'options', path: ['xTickLabelSpacing'], type: 'number', min: 0, max: 1000, fallback: 0, group: 'axis' },
  { id: 'bar.tickRotation', kinds: ['barchart'], home: 'options', path: ['xTickLabelRotation'], type: 'number', min: -90, max: 90, fallback: 0, group: 'axis' },
  { id: 'bar.fullHighlight', kinds: ['barchart'], home: 'options', path: ['fullHighlight'], type: 'bool', fallback: false, group: 'display' },
  // heatmap: the rows' range, the scale of the y axis (where the panel counts the values into bins, the scale of its bins), the cells left out, the legend
  { id: 'heat.yMin', kinds: ['heatmap'], home: 'options', path: ['yAxis', 'min'], type: 'number', fallback: '', group: 'axis' },
  { id: 'heat.yMax', kinds: ['heatmap'], home: 'options', path: ['yAxis', 'max'], type: 'number', fallback: '', group: 'axis' },
  { id: 'heat.scale', kinds: ['heatmap'], home: 'custom', path: ['scaleDistribution', 'type'], type: 'choice', choices: ['linear', 'log'], fallback: 'linear', group: 'axis', when: { home: 'options', path: ['calculate'], is: [false], dflt: false } },
  { id: 'heat.logBase', kinds: ['heatmap'], home: 'custom', path: ['scaleDistribution', 'log'], type: 'choice', choices: ['10', '2'], codes: { 10: 10, 2: 2 }, fallback: '10', group: 'axis', when: [{ id: 'heat.scale', is: ['log'] }, { home: 'options', path: ['calculate'], is: [false], dflt: false }] },
  { id: 'heat.calcScale', kinds: ['heatmap'], home: 'options', path: ['calculation', 'yBuckets', 'scale', 'type'], type: 'choice', choices: ['linear', 'log'], fallback: 'linear', group: 'axis', when: { home: 'options', path: ['calculate'], is: [true], dflt: false } },
  { id: 'heat.calcLogBase', kinds: ['heatmap'], home: 'options', path: ['calculation', 'yBuckets', 'scale', 'log'], type: 'choice', choices: ['10', '2'], codes: { 10: 10, 2: 2 }, fallback: '10', group: 'axis', when: [{ id: 'heat.calcScale', is: ['log'] }, { home: 'options', path: ['calculate'], is: [true], dflt: false }] },
  { id: 'heat.hideLE', kinds: ['heatmap'], home: 'options', path: ['filterValues', 'le'], type: 'number', fallback: '', group: 'display' },
  { id: 'heat.hideGE', kinds: ['heatmap'], home: 'options', path: ['filterValues', 'ge'], type: 'number', fallback: '', group: 'display' },
  { id: 'heat.legendPlacement', kinds: ['heatmap'], home: 'options', path: ['legend', 'placement'], type: 'choice', choices: ['bottom', 'right'], fallback: 'bottom', group: 'legend' },
  { id: 'heat.legendWidth', kinds: ['heatmap'], home: 'options', path: ['legend', 'width'], type: 'number', min: 1, max: 400, fallback: '', group: 'legend' },
  // pie chart: Grafana's "All values" shows one slice a value, up to the limit; the total in the middle of a donut
  { id: 'pie.values', kinds: ['piechart'], home: 'options', path: ['reduceOptions', 'values'], type: 'bool', fallback: false, group: 'value' },
  { id: 'pie.limit', kinds: ['piechart'], home: 'options', path: ['reduceOptions', 'limit'], type: 'number', min: 1, max: 1000, fallback: '', group: 'value', when: { id: 'pie.values', is: [true] } },
  { id: 'pie.showTotal', kinds: ['piechart'], home: 'options', path: ['showTotal'], type: 'bool', fallback: false, group: 'display', when: { home: 'options', path: ['pieType'], is: ['donut'], dflt: 'pie' } },
  { id: 'pie.sort', kinds: ['piechart'], home: 'options', path: ['sort'], type: 'choice', choices: ['none', 'desc', 'asc'], fallback: 'none', group: 'value' },
  // one bar or slice per value of each series instead of one figure per series
  { id: 'draw.eachValue', kinds: ['piechart', 'barchart'], home: 'options', path: ['kubeast.draw', 'eachValue'], type: 'bool', fallback: false, group: 'value' },
  { id: 'bar.limit', kinds: ['barchart'], home: 'options', path: ['reduceOptions', 'limit'], type: 'number', min: 1, max: 1000, fallback: 25, group: 'value', when: { id: 'draw.eachValue', is: [true] } },
  { id: 'bar.autoValues', kinds: ['barchart'], home: 'options', path: ['kubeast.draw', 'autoValues'], type: 'choice', choices: ['count', 'width'], fallback: 'count', group: 'display' },
  { id: 'bar.radius', kinds: ['barchart'], home: 'options', path: ['barRadius'], type: 'number', min: 0, max: 0.5, fallback: 0, group: 'draw' },
  { id: 'bar.colorByField', kinds: ['barchart'], home: 'options', path: ['colorByField'], type: 'text', fallback: '', group: 'display' },
  { id: 'bar.gridShow', kinds: ['barchart'], home: 'custom', path: ['axisGridShow'], type: 'bool', fallback: false, group: 'axis' },
  // text sizes in pixels; left empty the text is fitted to the tile
  { id: 'size.title', kinds: ['stat', 'gauge', 'bargauge', 'barchart'], home: 'options', path: ['text', 'titleSize'], type: 'number', min: 8, max: 200, fallback: '', group: 'display' },
  { id: 'size.value', kinds: ['stat', 'gauge', 'bargauge', 'barchart'], home: 'options', path: ['text', 'valueSize'], type: 'number', min: 8, max: 200, fallback: '', group: 'display' },
  { id: 'size.percent', kinds: ['stat'], home: 'options', path: ['text', 'percentSize'], type: 'number', min: 8, max: 200, fallback: '', group: 'display', when: { id: 'stat.percentChange', is: [true] } },
  { id: 'gauge.gradient', kinds: ['gauge'], home: 'options', path: ['effects', 'gradient'], type: 'bool', fallback: false, group: 'display' },
  { id: 'heat.colorMode', kinds: ['heatmap'], home: 'options', path: ['color', 'mode'], type: 'choice', choices: ['opacity', 'scheme'], fallback: 'opacity', group: 'display' },
  { id: 'heat.scheme', kinds: ['heatmap'], home: 'options', path: ['color', 'scheme'], type: 'text', fallback: '', group: 'display', when: { id: 'heat.colorMode', is: ['scheme'] } },
  { id: 'heat.yPlacement', kinds: ['heatmap'], home: 'options', path: ['yAxis', 'axisPlacement'], type: 'choice', choices: ['left', 'right', 'hidden'], fallback: 'left', group: 'axis' },
  { id: 'heat.yWidth', kinds: ['heatmap'], home: 'options', path: ['yAxis', 'axisWidth'], type: 'number', min: 1, max: 1000, fallback: '', group: 'axis' },
  { id: 'heat.yLabel', kinds: ['heatmap'], home: 'options', path: ['yAxis', 'axisLabel'], type: 'text', fallback: '', group: 'axis' },
  // stat, gauge and bar gauge: one tile a value (up to the limit) or one a series, and the tiles' direction
  { id: 'value.values', kinds: ['stat', 'gauge', 'bargauge'], home: 'options', path: ['reduceOptions', 'values'], type: 'bool', fallback: false, group: 'value' },
  { id: 'value.limit', kinds: ['stat', 'gauge', 'bargauge'], home: 'options', path: ['reduceOptions', 'limit'], type: 'number', min: 1, max: 1000, fallback: 25, group: 'value', when: { id: 'value.values', is: [true] } },
  // a series' name, or /expression/ for the ones whose name matches
  { id: 'value.fields', kinds: ['stat', 'gauge', 'bargauge', 'piechart'], home: 'options', path: ['reduceOptions', 'fields'], type: 'text', fallback: '', group: 'value' },
  { id: 'value.orientation', kinds: ['stat', 'gauge', 'bargauge'], home: 'options', path: ['orientation'], type: 'choice', choices: ['auto', 'horizontal', 'vertical'], fallback: 'auto', group: 'display' },
  { id: 'stat.justify', kinds: ['stat'], home: 'options', path: ['justifyMode'], type: 'choice', choices: ['auto', 'center'], fallback: 'auto', group: 'display' },
  { id: 'stat.wide', kinds: ['stat'], home: 'options', path: ['wideLayout'], type: 'bool', fallback: true, group: 'display', when: { id: 'stat.textMode', is: ['value_and_name'] } },
  { id: 'stat.percentChange', kinds: ['stat'], home: 'options', path: ['showPercentChange'], type: 'bool', fallback: false, group: 'display' },
  { id: 'stat.percentChangeColor', kinds: ['stat'], home: 'options', path: ['percentChangeColorMode'], type: 'choice', choices: ['standard', 'inverted', 'same_as_value'], fallback: 'standard', group: 'display', when: { id: 'stat.percentChange', is: [true] } },
  { id: 'gauge.barShape', kinds: ['gauge'], home: 'options', path: ['barShape'], type: 'choice', choices: ['rounded', 'flat'], fallback: 'rounded', group: 'display' },
  { id: 'gauge.segments', kinds: ['gauge'], home: 'options', path: ['segmentCount'], type: 'number', min: 1, max: 100, fallback: 1, group: 'display' },
  { id: 'gauge.segmentSpacing', kinds: ['gauge'], home: 'options', path: ['segmentSpacing'], type: 'number', min: 0, max: 1, fallback: 0.1, group: 'display' },
  // the value the arc starts from (a scale with a middle, such as -50 to 50)
  { id: 'gauge.neutral', kinds: ['gauge'], home: 'options', path: ['neutral'], type: 'number', fallback: '', group: 'display' },
  { id: 'gauge.thresholdLabels', kinds: ['gauge'], home: 'options', path: ['showThresholdLabels'], type: 'bool', fallback: false, group: 'display' },
  { id: 'gauge.sparkline', kinds: ['gauge'], home: 'options', path: ['sparkline'], type: 'bool', fallback: true, group: 'display' },
  // a gauge sizes by hand only where its tiles stand in a row or a column (the direction is not auto): vertical reads the least width, horizontal the least height
  { id: 'gauge.sizing', kinds: ['gauge'], home: 'options', path: ['sizing'], type: 'choice', choices: ['auto', 'manual'], fallback: 'auto', group: 'display', when: { id: 'value.orientation', is: ['horizontal', 'vertical'] } },
  { id: 'bargauge.sizing', kinds: ['bargauge'], home: 'options', path: ['sizing'], type: 'choice', choices: ['auto', 'manual'], fallback: 'auto', group: 'display' },
  { id: 'gauge.minWidth', kinds: ['gauge'], home: 'options', path: ['minVizWidth'], type: 'number', min: 1, max: 2000, fallback: 75, group: 'display', when: [{ id: 'gauge.sizing', is: ['manual'] }, { id: 'value.orientation', is: ['vertical'] }] },
  { id: 'gauge.minHeight', kinds: ['gauge'], home: 'options', path: ['minVizHeight'], type: 'number', min: 1, max: 2000, fallback: 75, group: 'display', when: [{ id: 'gauge.sizing', is: ['manual'] }, { id: 'value.orientation', is: ['horizontal'] }] },
  { id: 'bargauge.minWidth', kinds: ['bargauge'], home: 'options', path: ['minVizWidth'], type: 'number', min: 1, max: 2000, fallback: 8, group: 'display', when: [{ id: 'bargauge.sizing', is: ['manual'] }, { id: 'value.orientation', is: ['vertical'] }] },
  { id: 'bargauge.minHeight', kinds: ['bargauge'], home: 'options', path: ['minVizHeight'], type: 'number', min: 1, max: 2000, fallback: 16, group: 'display', when: [{ id: 'bargauge.sizing', is: ['manual'] }, { id: 'value.orientation', is: ['auto', 'horizontal'] }] },
  { id: 'bargauge.namePlacement', kinds: ['bargauge'], home: 'options', path: ['namePlacement'], type: 'choice', choices: ['auto', 'left', 'top', 'hidden'], fallback: 'left', group: 'display' },
  { id: 'bargauge.showUnfilled', kinds: ['bargauge'], home: 'options', path: ['showUnfilled'], type: 'bool', fallback: true, group: 'display' },
  { id: 'bargauge.valueMode', kinds: ['bargauge'], home: 'options', path: ['valueMode'], type: 'choice', choices: ['text', 'color', 'hidden'], fallback: 'text', group: 'display' },
  { id: 'axis.label', kinds: [...DRAWN, 'barchart'], home: 'custom', path: ['axisLabel'], type: 'text', fallback: '', group: 'axis' },
  { id: 'axis.softMin', kinds: [...TRENDED, 'barchart'], home: 'custom', path: ['axisSoftMin'], type: 'number', fallback: '', group: 'axis' },
  { id: 'axis.softMax', kinds: [...TRENDED, 'barchart'], home: 'custom', path: ['axisSoftMax'], type: 'number', fallback: '', group: 'axis' },
  { id: 'draw.centerZero', kinds: [...DRAWN, 'barchart'], home: 'custom', path: ['axisCenteredZero'], type: 'bool', fallback: false, group: 'axis' },
  { id: 'axis.placement', kinds: [...DRAWN, 'barchart'], home: 'custom', path: ['axisPlacement'], type: 'choice', choices: ['auto', 'left', 'right', 'hidden'], fallback: 'auto', group: 'axis' },
  { id: 'stat.calcs', kinds: ['stat', 'gauge', 'bargauge'], home: 'options', path: ['reduceOptions', 'calcs'], type: 'calc1', choices: [...CALCS], fallback: 'lastNotNull', group: 'value' },
  { id: 'stat.colorMode', kinds: ['stat'], home: 'options', path: ['colorMode'], type: 'choice', choices: ['value', 'background', 'background_solid', 'none'], fallback: 'value', group: 'display' },
  { id: 'stat.graphMode', kinds: ['stat'], home: 'options', path: ['graphMode'], type: 'choice', choices: ['area', 'none'], fallback: 'area', group: 'display' },
  { id: 'stat.textMode', kinds: ['stat'], home: 'options', path: ['textMode'], type: 'choice', choices: ['auto', 'value', 'value_and_name', 'name', 'none'], fallback: 'auto', group: 'display' },
  { id: 'gauge.shape', kinds: ['gauge'], home: 'options', path: ['shape'], type: 'choice', choices: ['gauge', 'circle'], fallback: 'gauge', group: 'display' },
  { id: 'gauge.barWidth', kinds: ['gauge'], home: 'options', path: ['barWidthFactor'], type: 'number', min: 0.1, max: 1, fallback: 1, group: 'display' },
  { id: 'gauge.markers', kinds: ['gauge'], home: 'options', path: ['showThresholdMarkers'], type: 'bool', fallback: true, group: 'display' },
  { id: 'bar.mode', kinds: ['bargauge'], home: 'options', path: ['displayMode'], type: 'choice', choices: ['basic', 'lcd', 'gradient'], fallback: 'basic', group: 'display' },
  { id: 'table.header', kinds: ['table'], home: 'options', path: ['showHeader'], type: 'bool', fallback: true, group: 'columns' },
  { id: 'table.footer', kinds: ['table'], home: 'options', path: ['footer', 'show'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'table.footerCalc', kinds: ['table'], home: 'options', path: ['footer', 'reducer'], type: 'calcs', choices: [...CALCS], fallback: 'sum', group: 'columns' },
  // the footer's columns by name (none is every column) and one more line counting the rows
  { id: 'table.footerFields', kinds: ['table'], home: 'options', path: ['footer', 'fields'], type: 'names', fallback: '', group: 'columns', when: { id: 'table.footer', is: [true] } },
  { id: 'table.countRows', kinds: ['table'], home: 'options', path: ['footer', 'countRows'], type: 'bool', fallback: false, group: 'columns', when: { id: 'table.footer', is: [true] } },
  // Grafana's switch: pages by a default size where no rows per page are written
  { id: 'table.pagination', kinds: ['table'], home: 'options', path: ['footer', 'enablePagination'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'table.cell', kinds: ['table'], home: 'custom', path: ['cellOptions', 'type'], type: 'choice', choices: ['auto', 'color-text', 'color-background', 'gauge', 'pill', 'json-view'], fallback: 'auto', group: 'columns' },
  { id: 'table.cellMode', kinds: ['table'], home: 'custom', path: ['cellOptions', 'mode'], type: 'choice', choices: ['basic', 'gradient', 'lcd'], fallback: 'basic', group: 'columns', when: { id: 'table.cell', is: ['color-background', 'gauge'] } },
  { id: 'table.cellValue', kinds: ['table'], home: 'custom', path: ['cellOptions', 'valueDisplayMode'], type: 'choice', choices: ['color', 'text', 'hidden'], fallback: 'color', group: 'columns', when: { id: 'table.cell', is: ['gauge'] } },
  { id: 'table.cellRow', kinds: ['table'], home: 'custom', path: ['cellOptions', 'applyToRow'], type: 'bool', fallback: false, group: 'columns', when: { id: 'table.cell', is: ['color-background'] } },
  { id: 'table.filter', kinds: ['table'], home: 'custom', path: ['filterable'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'table.page', kinds: ['table'], home: 'options', path: ['pageSize'], type: 'number', min: 0, max: 500, fallback: 0, group: 'columns' },
  { id: 'tableLayout.columns', kinds: ['table'], home: 'options', path: ['columns'], type: 'names', fallback: '', group: 'columns' },
  { id: 'tableLayout.align', kinds: ['table'], home: 'custom', path: ['align'], type: 'choice', choices: ['auto', 'left', 'center', 'right'], fallback: 'auto', group: 'columns' },
  // on (wrapped at spaces) is what a table without the key draws; off keeps a cell on one line
  { id: 'tableLayout.wrap', kinds: ['table'], home: 'custom', path: ['cellOptions', 'wrapText'], type: 'bool', fallback: true, group: 'columns' },
  { id: 'tableLayout.cellHeight', kinds: ['table'], home: 'options', path: ['cellHeight'], type: 'choice', choices: ['sm', 'md', 'lg'], fallback: 'sm', group: 'columns' },
  { id: 'tableLayout.rowNumbers', kinds: ['table'], home: 'options', path: ['showRowNumbers'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'tableLayout.zebra', kinds: ['table'], home: 'options', path: ['zebra'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'tableLayout.typeIcons', kinds: ['table'], home: 'options', path: ['showTypeIcons'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'tableLayout.hoverOverflow', kinds: ['table'], home: 'custom', path: ['hoverOverflow'], type: 'bool', fallback: false, group: 'columns' },
  { id: 'tableLayout.minWidth', kinds: ['table'], home: 'custom', path: ['minWidth'], type: 'number', min: 20, max: 1000, fallback: '', group: 'columns' },
  { id: 'tableLayout.width', kinds: ['table'], home: 'custom', path: ['width'], type: 'number', min: 20, max: 1000, fallback: '', group: 'columns' },
  { id: 'logs.time', kinds: ['logs'], home: 'options', path: ['showTime'], type: 'bool', fallback: false, group: 'lines' },
  { id: 'logs.labels', kinds: ['logs'], home: 'options', path: ['showLabels'], type: 'bool', fallback: false, group: 'lines' },
  { id: 'logs.wrap', kinds: ['logs'], home: 'options', path: ['wrapLogMessage'], type: 'bool', fallback: false, group: 'lines' },
  { id: 'logs.prettify', kinds: ['logs'], home: 'options', path: ['prettifyLogMessage'], type: 'bool', fallback: false, group: 'lines' },
  { id: 'logs.dedup', kinds: ['logs'], home: 'options', path: ['dedupStrategy'], type: 'choice', choices: ['none', 'exact', 'numbers', 'signature'], fallback: 'none', group: 'lines' },
  { id: 'logs.resolution', kinds: ['logs'], home: 'options', path: ['timestampResolution'], type: 'choice', choices: ['none', 'ms', 'ns'], fallback: 'none', group: 'lines' },
  { id: 'logs.level', kinds: ['logs'], home: 'options', path: ['showLevel'], type: 'bool', fallback: true, group: 'lines', alsoRead: { home: 'options', path: ['showLogLevel'] } },
  { id: 'logs.fontSize', kinds: ['logs'], home: 'options', path: ['fontSize'], type: 'choice', choices: ['default', 'small'], fallback: 'default', group: 'lines' },
  // without the key every line shows all its labels; with it (true or false) the labels column holds the ones the lines do not share, and true adds the shared ones above
  { id: 'logs.labelRule', kinds: ['logs'], home: 'options', path: ['showCommonLabels'], type: 'tri', choices: ['all', 'unique', 'common'], fallback: 'all', group: 'lines' },
  // the fields shown as columns, at most six
  { id: 'logs.fields', kinds: ['logs'], home: 'options', path: ['displayedFields'], type: 'names', fallback: '', group: 'lines' },
  { id: 'logs.highlight', kinds: ['logs'], home: 'options', path: ['syntaxHighlighting'], type: 'bool', fallback: false, group: 'lines' },
  { id: 'logs.details', kinds: ['logs'], home: 'options', path: ['enableLogDetails'], type: 'bool', fallback: true, group: 'lines' },
  { id: 'logs.detailsMode', kinds: ['logs'], home: 'options', path: ['detailsMode'], type: 'choice', choices: ['sidebar', 'inline'], fallback: 'sidebar', group: 'lines', when: { id: 'logs.details', is: [true] } },
  { id: 'logs.order', kinds: ['logs'], home: 'options', path: ['sortOrder'], type: 'choice', choices: ['Descending', 'Ascending'], fallback: 'Descending', group: 'lines' },
  { id: 'logs.controls', kinds: ['logs'], home: 'options', path: ['showControls'], type: 'bool', fallback: true, group: 'lines' },
  // switches: ticks, grid lines and a titled y axis (and the axis settings below, which these kinds read only with it); marks on a candlestick
  { id: 'draw.axes', kinds: ['histogram', 'candlestick', 'xychart', 'trend'], home: 'options', path: ['kubeast.draw', 'axes'], type: 'bool', fallback: false, group: 'axis' },
  { id: 'draw.marks', kinds: ['candlestick'], home: 'options', path: ['kubeast.draw', 'marks'], type: 'bool', fallback: false, group: 'draw' },
  { id: 'axes.label', kinds: ['histogram', 'candlestick', 'xychart', 'trend'], home: 'custom', path: ['axisLabel'], type: 'text', fallback: '', group: 'axis', when: { id: 'draw.axes', is: [true] } },
  { id: 'axes.width', kinds: ['histogram', 'candlestick', 'xychart'], home: 'custom', path: ['axisWidth'], type: 'number', min: 1, max: 1000, fallback: '', group: 'axis', when: { id: 'draw.axes', is: [true] } },
  { id: 'axes.gridShow', kinds: ['histogram', 'candlestick', 'xychart'], home: 'custom', path: ['axisGridShow'], type: 'bool', fallback: true, group: 'axis', when: { id: 'draw.axes', is: [true] } },
  // Kubeast's own switches: each changes what a key above draws, and without it the panel draws as before
  { id: 'logs.streamLabels', kinds: ['logs'], home: 'options', path: ['kubeast.draw', 'labels'], type: 'choice', choices: ['fixed', 'unique'], fallback: 'fixed', group: 'lines', when: { id: 'logs.labels', is: [true] } },
  { id: 'logs.fieldsOnly', kinds: ['logs'], home: 'options', path: ['kubeast.draw', 'fieldsOnly'], type: 'bool', fallback: false, group: 'lines' },
  { id: 'logs.dedupRule', kinds: ['logs'], home: 'options', path: ['kubeast.draw', 'dedup'], type: 'choice', choices: ['console', 'grafana'], fallback: 'console', group: 'lines', when: { id: 'logs.dedup', is: ['exact', 'signature'] } },
]

export const optionsFor = (kind: string): OptionDef[] => OPTION_DEFS.filter((d) => (d.kinds as string[]).includes(kind))

type Bag = Record<string, unknown>

const isBag = (v: unknown): v is Bag => !!v && typeof v === 'object' && !Array.isArray(v)

/** The value written at the option's place, or undefined where nothing is. */
export function readAt(bag: Bag | undefined, path: string[]): unknown {
  let at: unknown = bag
  for (const key of path) {
    if (!isBag(at)) return undefined
    at = at[key]
  }
  return at
}

/** A copy of the bag with a value written at the path, or the key taken out (and the empty objects above it) for undefined. */
export function writeAt(bag: Bag | undefined, path: string[], value: unknown): Bag {
  const out: Bag = { ...(bag ?? {}) }
  const [head, ...rest] = path
  if (rest.length === 0) {
    if (value === undefined) delete out[head]
    else out[head] = value
    return out
  }
  const inner = writeAt(isBag(out[head]) ? (out[head] as Bag) : undefined, rest, value)
  if (Object.keys(inner).length === 0) delete out[head]
  else out[head] = inner
  return out
}

/** The panel's options as an object, or null where the options text is not an object (the controls then wait, so typed JSON is never overwritten). */
export function optionsBag(text: string): Bag | null {
  if (!text.trim()) return {}
  try {
    const v = JSON.parse(text) as unknown
    return isBag(v) ? v : null
  } catch {
    return null
  }
}

/** The form with one option written: into the options text or the draw settings, whichever holds it; null where the options text is not an object. */
export function writeOption(form: PanelForm, def: OptionDef, value: unknown): Partial<PanelForm> | null {
  const change = withOption(form, def, value)
  // formatting lines wraps them too: turning wrap off turns off the formatting the import wrote for it, else the switch would seem dead
  const bag = optionsBag(form.options)
  if (!change || def.id !== 'logs.wrap' || value === true || !form.formattingWritten || bag?.wrapLogMessage !== true || bag.prettifyLogMessage !== true) return change
  const next = { ...form, ...change }
  return { ...change, ...withOption(next, OPTION_DEFS.find((d) => d.id === 'logs.prettify')!, false) }
}

export function withOption(form: PanelForm, def: OptionDef, value: unknown): Partial<PanelForm> | null {
  if (def.alsoRead) {
    // the place the drawing falls back to is taken out, so what the control shows is what is drawn
    const other = def.alsoRead
    const own = withOption(form, { ...def, alsoRead: undefined }, value)
    if (!own) return null
    const rest = withOption({ ...form, ...own }, { ...def, alsoRead: undefined, home: other.home, path: other.path }, undefined)
    return rest ? { ...own, ...rest } : own
  }
  if (def.fixedIn && isBag(readAt(form.custom, def.path))) return { custom: writeAt(form.custom, [...def.path, 'fixed'], value) }
  if (def.home === 'custom') return { custom: writeAt(form.custom, def.path, value) }
  if (def.home === 'ext') return { extra: writeAt(form.extra, def.path, value) }
  const bag = optionsBag(form.options)
  if (!bag) return null
  const next = writeAt(bag, def.path, value)
  return { options: Object.keys(next).length > 0 ? JSON.stringify(next, null, 2) : '' }
}

/** A calcs list as the option holds it: a legend's is a list, a table footer's reducer too, a reduceOptions' too. */
export const calcList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [])

/** The value an option stands at as the control shows it: a choice or a number's text, a switch's boolean, a calcs' list. */
export function shownValue(def: OptionDef, raw: unknown): string | boolean | string[] {
  if (def.type === 'bool') return typeof raw === 'boolean' ? raw : (def.fallback as boolean)
  if (def.type === 'calcs') return calcList(raw)
  if (def.type === 'calc1') return calcList(raw)[0] ?? String(def.fallback)
  if (def.type === 'nullsGap') return raw === true ? 'always' : typeof raw === 'number' && raw > 0 ? 'gap' : 'never'
  if (def.type === 'tri') return raw === true ? (def.choices?.[2] ?? 'true') : raw === false ? (def.choices?.[1] ?? 'false') : (def.choices?.[0] ?? 'absent')
  if (def.type === 'number') return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : ''
  if (def.type === 'text') return typeof raw === 'string' ? raw : ''
  if (def.type === 'names') return calcList(raw).join(', ')
  if (def.codes && typeof raw === 'number') return Object.keys(def.codes).find((k) => def.codes?.[k] === raw) ?? String(raw)
  // a legend that is hidden reads as a hidden mode; the switch above it says so
  return typeof raw === 'string' ? raw : String(def.fallback)
}

/** The value written for the option in the form, undefined where nothing is. */
export function rawIn(form: PanelForm, def: OptionDef): unknown {
  if (def.alsoRead) {
    const own = rawIn(form, { ...def, alsoRead: undefined })
    return own !== undefined ? own : rawIn(form, { ...def, alsoRead: undefined, home: def.alsoRead.home, path: def.alsoRead.path })
  }
  if (def.fixedIn) {
    const raw = readAt(form.custom, def.path)
    return isBag(raw) ? raw.fixed : raw
  }
  if (def.home === 'custom') return readAt(form.custom, def.path)
  if (def.home === 'ext') return readAt(form.extra, def.path)
  return readAt(optionsBag(form.options) ?? {}, def.path)
}

/** Whether the option's control is there: it has no `when`, or the option it waits on stands at one of the values. */
export function isActive(form: PanelForm, def: OptionDef): boolean {
  if (!def.when) return true
  const holds = (when: OptionWhen): boolean => {
    if ('id' in when) {
      const other = OPTION_DEFS.find((d) => d.id === when.id)
      // the option it waits on counts only while its own control is there
      return !!other && isActive(form, other) && when.is.includes(shownValue(other, rawIn(form, other)) as string | boolean)
    }
    const raw = rawIn(form, { ...def, home: when.home, path: when.path })
    return when.is.includes(raw === undefined ? when.dflt : raw)
  }
  return (Array.isArray(def.when) ? def.when : [def.when]).every(holds)
}

/**
 * What typing into a number option's box does to the document. A text that is not yet a whole number ("-", "0.", "1e")
 * or lies outside the option's range while it is typed is held: nothing is written and the box keeps the letters, so
 * "-5" and "0.5" can be typed one letter at a time. An empty box clears the option; a complete number in range is written.
 * The range is applied when the box is left (`valueToWrite`), not while typing.
 */
export function typedNumber(def: OptionDef, text: string): { hold: true } | { hold: false; write: unknown } {
  const t = text.trim()
  if (t === '') return { hold: false, write: undefined }
  if (!/^-?\d+(\.\d+)?$/.test(t)) return { hold: true }
  const n = Number(t)
  if ((def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) return { hold: true }
  return { hold: false, write: valueToWrite(def, t) }
}

/** What to write for what the person chose: undefined (nothing written) for the fallback, so a untouched option stays out of the document. */
export function valueToWrite(def: OptionDef, chosen: string | boolean | string[], gap?: number): unknown {
  if (def.type === 'bool') return chosen === def.fallback ? undefined : chosen
  if (def.type === 'calcs') return Array.isArray(chosen) && chosen.length > 0 ? chosen : undefined
  if (def.type === 'calc1') return chosen === String(def.fallback) ? undefined : [chosen]
  if (def.type === 'nullsGap') {
    if (chosen === 'always') return true
    if (chosen === 'gap') return gap && gap > 0 ? gap : 1
    return undefined
  }
  if (def.type === 'tri') return chosen === def.choices?.[2] ? true : chosen === def.choices?.[1] ? false : undefined
  if (def.type === 'text') return typeof chosen === 'string' && chosen.trim() !== '' ? chosen : undefined
  if (def.type === 'names') {
    const names = (typeof chosen === 'string' ? chosen : '').split(',').map((s) => s.trim()).filter(Boolean)
    return names.length > 0 ? names : undefined
  }
  if (def.codes && typeof chosen === 'string') return chosen === String(def.fallback) ? undefined : def.codes[chosen]
  if (def.type === 'number') {
    const n = typeof chosen === 'string' && chosen.trim() !== '' ? Number(chosen) : NaN
    if (!Number.isFinite(n)) return undefined
    return Math.min(def.max ?? n, Math.max(def.min ?? n, n))
  }
  return chosen === String(def.fallback) ? undefined : chosen
}
