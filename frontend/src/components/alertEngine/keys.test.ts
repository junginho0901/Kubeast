import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// The catalog test reads keys written in quotes only; these are put together in the engine's screens.
const BUILT: Record<string, string[]> = {
  kind: ['metric', 'event'],
  health: ['ok', 'nodata', 'error', 'unknown'],
  disabled: ['user', 'owner_gone', 'owner_grant', 'cluster_gone'],
  noData: ['ok', 'nodata', 'alerting', 'keep_last'],
  onError: ['ok', 'error', 'alerting', 'keep_last'],
  'history.state': ['normal', 'pending', 'firing'],
  'history.reason': ['settings', 'error', 'nodata', 'outage', 'deleted', 'disabled', 'cluster_gone', 'owner_gone', 'owner_grant'],
  edit: ['labels', 'annotations'],
  event: ['reasons', 'kinds', 'include', 'exclude', 'involvedNames', 'messageRegex'],
  policy: ['groupWait', 'groupInterval', 'repeat'],
  warning: ['sameNameInbox', 'sameNameCluster', 'engineAccess', 'seriesEvents', 'eventsIncomplete'],
}

const at = (catalog: unknown, key: string) => key.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], catalog)

describe('the engine screens\' built keys', () => {
  it('are in both catalogs', () => {
    const keys = Object.entries(BUILT).flatMap(([block, names]) => names.map((n) => `alertEngine.${block}.${n}`))
    expect(keys.filter((k) => typeof at(en, k) !== 'string' || typeof at(ko, k) !== 'string')).toEqual([])
  })
})
