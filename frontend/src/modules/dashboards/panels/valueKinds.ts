/** The panel kinds whose body draws a value menu (every body wrapped in `WithValueLinks`): the view page gives each of them its environment. */
export const VALUE_KINDS: readonly string[] = [
  'table', 'stat', 'timeseries', 'piechart', 'barchart',
  'gauge', 'bargauge', 'heatmap', 'state-timeline', 'status-history', 'trend', 'xychart',
  'histogram', 'candlestick', 'geomap', 'canvas', 'nodeGraph',
]
