// The example in an empty query box. A log store's names the store's namespace label (logNames.ts); with none told there
// is no right example and the box shows none.

import type { TFunction } from 'i18next'

import { PLAIN_LOG_NAMES, type LogNames } from '@/utils/logNames'

export function queryExample(t: TFunction, store: string, names: LogNames = PLAIN_LOG_NAMES): string {
  if (store !== 'loki' && store !== 'victorialogs') return t(`dashboards.explore.queryExample.${store}`)
  return names.namespace ? t(`dashboards.explore.queryExample.${store}`, { selector: `{${names.namespace}="web"}`, interpolation: { escapeValue: false } }) : ''
}
