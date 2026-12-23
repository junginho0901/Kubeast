import type { Row, Signal } from './model'

/** Whether a row has a cell an alerting rule of this name covers (a rule of that name in any group counts). */
export function rowHasRule(row: Row, name: string): boolean {
  return (Object.keys(row.cells) as Signal[]).some((s) => row.cells[s].rules.some((r) => r.name === name))
}

/** The rows the rule named in the address covers; with no name, all of them. It reads nothing: the rows are the ones already read. */
export function rowsOfRule(rows: Row[], name: string): Row[] {
  return name ? rows.filter((r) => rowHasRule(r, name)) : rows
}

/** The rule name of the address, held to a sensible length. */
export function ruleParam(value: string | null): string {
  return (value ?? '').slice(0, 200)
}
