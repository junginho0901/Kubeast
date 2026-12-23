import type { TFunction } from 'i18next'

import { tokenColor } from '../../format'
import { COLOR_TOKENS } from '../../model'
import type { Choice } from '../controls'

// The hue each token draws, as DESIGN.md names it: series-2 (violet) and series-10 (purple) are two colours.
const SERIES_HUES = ['sky', 'violet', 'green', 'amber', 'red', 'pink', 'cyan', 'lime', 'orange', 'purple'] as const
const STATE_HUES: Record<string, string> = { 'state-ok': 'green', 'state-warn': 'amber', 'state-crit': 'red', 'state-info': 'sky', neutral: 'grey' }

/** What a colour token reads as in a list: its translated name and its hue, with the colour itself as the swatch. */
export function colourChoice(t: TFunction, token: string): Choice {
  const series = /^series-(10|[1-9])$/.exec(token)
  if (series) {
    const n = Number(series[1])
    return { value: token, swatch: tokenColor(token), label: t('dashboards.edit.colour.label', { name: t('dashboards.edit.colour.series', { n }), hue: t(`dashboards.edit.colour.hue.${SERIES_HUES[n - 1]}`) }) }
  }
  if (STATE_HUES[token]) return { value: token, swatch: tokenColor(token), label: t('dashboards.edit.colour.label', { name: t(`dashboards.edit.colour.${token}`), hue: t(`dashboards.edit.colour.hue.${STATE_HUES[token]}`) }) }
  return { value: token, label: t('dashboards.edit.kept', { value: token }) }
}

/** The colour choices of the four colour fields (an override, the fixed colour, a threshold step, a value mapping); a token the model does not name stays as the one chosen. */
export function colourChoices(t: TFunction, current = ''): Choice[] {
  const tokens: string[] = [...COLOR_TOKENS]
  if (current && !tokens.includes(current)) tokens.push(current)
  return tokens.map((x) => colourChoice(t, x))
}
