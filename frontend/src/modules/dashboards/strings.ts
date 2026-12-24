import type { i18n as I18n } from 'i18next'

import i18n from '@/i18n'
import en from './locales/en.json'
import ko from './locales/ko.json'

// The module's strings (dashboards.*) are its own catalog, not the console's (src/i18n/locales): they load with the
// module's chunks, so a console with the module off fetches none of them. Each page of the module imports this file,
// which adds them to the console's i18next before the page draws; the shell's menu label (nav.dashboards) stays in the
// console's catalog.
export const DASHBOARDS_CATALOGS = { en, ko }

/** Adds the module's strings to an i18next instance; an entry it already holds stays. */
export function addDashboardsStrings(instance: I18n): void {
  for (const [lng, catalog] of Object.entries(DASHBOARDS_CATALOGS)) instance.addResourceBundle(lng, 'translation', catalog, true, false)
}

addDashboardsStrings(i18n)
