import { BY_NAME_MODE } from '../../format'

/** The colour modes the editor offers, in its order (a mode the panel already holds besides these stays as it came). */
export const COLOR_MODES = ['palette-classic', BY_NAME_MODE, 'thresholds', 'fixed']

/** The schemes that run along the value, Grafana's continuous ones and Shades (format.ts `positionToken`). */
export const POSITION_MODES = [
  'continuous-GrYlRd', 'continuous-RdYlGr', 'continuous-BlYlRd', 'continuous-YlRd', 'continuous-YlBl', 'continuous-BlPu',
  'continuous-blues', 'continuous-greens', 'continuous-reds', 'continuous-purples', 'shades',
]

// the kinds that colour a value by where it falls in the range (valueToken), and a time series' lines (seriesByToken)
const POSITION_KINDS = ['timeseries', 'stat', 'gauge', 'bargauge', 'barchart']

/** The colour modes offered for a kind: the schemes that run along the value only to the kinds that read them. */
export const colourModesFor = (kind: string): string[] => (POSITION_KINDS.includes(kind) ? [...COLOR_MODES, ...POSITION_MODES] : COLOR_MODES)
