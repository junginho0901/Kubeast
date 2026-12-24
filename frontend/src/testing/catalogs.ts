import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// For unit tests: the catalogs the screens read, the console's (src/i18n/locales) with each module's own
// (src/modules/<name>/locales/<language>.json, which the module's pages add to i18next when they load). The module
// files are read from the disk, since shared code imports no module.

const MODULES = join(process.cwd(), 'src', 'modules')

/** Each module's catalog file of a language. */
export function moduleCatalogFiles(lng: 'en' | 'ko'): string[] {
  return readdirSync(MODULES, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(MODULES, e.name, 'locales', `${lng}.json`))
    .filter((p) => existsSync(p))
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// add's entries go in under base's; an entry base holds stays, as i18next's addResourceBundle(…, deep, no overwrite)
function merged(base: Record<string, unknown>, add: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(add)) out[k] = isObject(out[k]) && isObject(v) ? merged(out[k] as Record<string, unknown>, v) : out[k] ?? v
  return out
}

function withModules<T extends object>(catalog: T, lng: 'en' | 'ko'): T {
  const start = catalog as unknown as Record<string, unknown>
  return moduleCatalogFiles(lng).reduce((all, f) => merged(all, JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>), start) as unknown as T
}

/** The English catalog the screens read: the console's and every module's. */
export const enWithModules = withModules(en, 'en')
/** The Korean catalog the screens read: the console's and every module's. */
export const koWithModules = withModules(ko, 'ko')
