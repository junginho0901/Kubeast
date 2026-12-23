// Which variable reads which (8-11): a variable's query, regex and "all" value may name other variables ($name, ${name}, [[name]]).
// The list is read in order, so a variable that reads one defined after it reads nothing of it; this says so before it is saved.

import type { Variable } from '../model'
import { REFERENCE } from '../variables'

export interface VariableDep {
  name: string
  // the variables of this list it reads, in the order they are written
  reads: string[]
  // of those, the ones defined after it (they are not worked out when it is)
  late: string[]
  // 0 for a variable that reads none; one more than the deepest variable it reads that comes before it
  level: number
}

// What the variable's own value is worked out from: its query (the only text other variables are written into when it is read).
// The regex and the label are used as written, so they hold no dependency; the "all" value is written in when a panel is read,
// so it is a read of the variable it names but never one that has to be worked out first.
const exprOf = (v: Variable): string => (typeof v.query?.expr === 'string' ? v.query.expr : '')
const allValueOf = (v: Variable): string => (typeof v.allValue === 'string' ? v.allValue : '')

/** The names a text refers to, in the order they are first written. */
export function referencedNames(text: string): string[] {
  const out: string[] = []
  const re = new RegExp(REFERENCE.source, 'g')
  for (const m of text.matchAll(re)) {
    const name = m[1] ?? m[2] ?? m[4]
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** The dependencies of a list of variables, one entry for each, in the list's order. */
export function variableDependencies(variables: Variable[]): VariableDep[] {
  const index = new Map(variables.map((v, i) => [v.name, i]))
  const levels: number[] = []
  return variables.map((v, i) => {
    const known = (n: string) => n !== v.name && index.has(n)
    const fromExpr = referencedNames(exprOf(v)).filter(known)
    const reads = [...fromExpr, ...referencedNames(allValueOf(v)).filter((n) => known(n) && !fromExpr.includes(n))]
    const late = fromExpr.filter((n) => (index.get(n) as number) > i)
    const before = fromExpr.filter((n) => (index.get(n) as number) < i)
    const level = before.length === 0 ? 0 : 1 + Math.max(...before.map((n) => levels[index.get(n) as number]))
    levels[i] = level
    return { name: v.name, reads, late, level }
  })
}
