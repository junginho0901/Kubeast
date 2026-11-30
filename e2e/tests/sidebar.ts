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
