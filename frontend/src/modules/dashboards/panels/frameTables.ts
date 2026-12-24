/** The kinds whose body draws its own table when the menu asks for one (the time series, the flame graph's Top table, the native histogram's buckets). */
export const OWN_TABLE_KINDS = ['timeseries', 'flamegraph', 'nativehistogram']

/** The kinds that read series and have no table of their own: the menu's table shows each series' last, smallest, largest and mean value in their place. */
export const FRAME_TABLE_KINDS = ['stat', 'gauge', 'bargauge', 'heatmap', 'histogram', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick', 'geomap']

/** Whether the panel menu can show this kind's values as a table. */
export const hasTableView = (kind: string): boolean => OWN_TABLE_KINDS.includes(kind) || FRAME_TABLE_KINDS.includes(kind)

/** Whether the frame draws that table itself (the body draws no table for this kind). */
export const framesTableOf = (kind: string): boolean => FRAME_TABLE_KINDS.includes(kind)
