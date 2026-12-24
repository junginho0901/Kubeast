import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The sidebar as the app lists it: the `menus` of the console module's contract, which the layout draws through the
// module registry (frontend/src/modules/registry.ts). Read as text, so the specs and the guard need none of the
// frontend's code.

export const CONSOLE_CONTRACT = join(__dirname, '../../frontend/src/modules/console/contract.ts')

// The source of the contract's `menus: [ … ]` list, strings and comments skipped.
export function sidebarSource(src = readFileSync(CONSOLE_CONTRACT, 'utf8')): string {
  const key = /\bmenus:\s*\[/.exec(src)
  if (!key) throw new Error(`${CONSOLE_CONTRACT} has no "menus: [": the specs read the sidebar there`)
  const open = key.index + key[0].length - 1
  let depth = 0
  let quote = ''
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i)
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i) + 1
    else if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) return src.slice(open, i + 1)
  }
  throw new Error(`${CONSOLE_CONTRACT}: the menus list does not close`)
}

// Every sidebar entry's address, in the sidebar's order ("/storage?tab=pvcs" keeps its tab).
export function sidebarHrefs(src = sidebarSource()): string[] {
  const hrefs = [...new Set([...src.matchAll(/\bhref:\s*'([^']+)'/g)].map((m) => m[1]))]
  if (hrefs.length < 60) throw new Error(`${CONSOLE_CONTRACT}: the menus list ${hrefs.length} addresses, not the sidebar's 70-odd: the parse no longer finds them`)
  return hrefs
}

// The modules a run has turned on besides console (the chart's modules.<name>.enabled): E2E_MODULES_ON, a comma list.
// None by default, so a run on an install without them reads the sidebar it always read.
export function modulesOn(env = process.env.E2E_MODULES_ON ?? ''): string[] {
  return [...new Set(env.split(',').map((m) => m.trim()).filter((m) => m && m !== 'console'))]
}

export const moduleContract = (name: string): string => join(__dirname, '../../frontend/src/modules', name, 'contract.ts')

// The source of the list that `key` opens in a contract (`menus: [` or `routes: [`), strings and comments skipped.
function listAfter(src: string, key: RegExp, what: string): string {
  const found = key.exec(src)
  if (!found) throw new Error(`${what} has no ${key}: the specs read the module's screens there`)
  const open = found.index + found[0].length - 1
  let depth = 0
  let quote = ''
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i)
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i) + 1
    else if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) return src.slice(open, i + 1)
  }
  throw new Error(`${what}: the list does not close`)
}

// The addresses a turned-on module's screens have that a run can open as they are: each `href` of its contract's menus,
// and each of its `routes` that names no parameter (dashboards/new, dashboards/import), so a screen the menu does not list
// is read too. A parameter route (dashboards/:id/edit) needs a thing to open and is the module's own spec's.
export function moduleHrefs(name: string, src = readFileSync(moduleContract(name), 'utf8')): string[] {
  const what = moduleContract(name)
  const menus = listAfter(src, /\bmenus:\s*\[/, what)
  const routes = listAfter(src, /\broutes:\s*\[/, what)
  const fromMenus = [...menus.matchAll(/\bhref:\s*'([^']+)'/g)].map((m) => m[1])
  const fromRoutes = [...routes.matchAll(/\bpath:\s*'([^':]+)'/g)].map((m) => `/${m[1]}`)
  const hrefs = [...new Set([...fromMenus, ...fromRoutes])]
  if (hrefs.length === 0) throw new Error(`${what}: no screen address found: the parse no longer finds them`)
  return hrefs
}

// Every screen of the console and of the modules the run has turned on (modulesOn).
export function screenHrefs(modules = modulesOn()): string[] {
  return [...new Set([...sidebarHrefs(), ...modules.flatMap((m) => moduleHrefs(m))])]
}
