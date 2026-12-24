import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// index.css names each colour by its role (@theme inline: --color-bg-brand-solid: var(--color-primary-600)). A rule
// about steps reads a role as the step it names, so the rule holds for a class written either way.
const ROLES = new Map(
  [...readFileSync(join(process.cwd(), 'src', 'index.css'), 'utf8').matchAll(/--color-((?:fg|bg|stroke|notice|badge|summary|drain)-[\w-]+):\s*(?:var\(--color-([\w-]+)\)|#fff|var\(--ui-on-brand, #fff\));/g)]
    .map((m): [string, string] => [m[1], m[2] ?? 'white']),
)

/** how many roles name one step or white; a test that reads roles expects it above zero */
export const rolesRead = ROLES.size

/** the step a role names, `red-700` for `bg-critical-solid-strong`; the name itself when it is no such role */
export const stepOf = (name: string): string => ROLES.get(name) ?? name

/** `text` with each role class written as the step it names: hover:bg-bg-critical-tint/40 is hover:bg-red-900/40 */
export const withSteps = (text: string): string =>
  text.replace(/(?<=(?:^|[\s"'`:!([])(?:text|bg|border|ring|outline|accent|fill|stroke|divide)-)(?:fg|bg|stroke|notice|badge|summary|drain)-[a-z][a-z-]*[a-z]/g, stepOf)
