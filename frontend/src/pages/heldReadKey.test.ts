import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// useHeldRead keeps when a failure began; another read (another namespace, search, cluster) begins at its own time. A
// call names the read's key unless its query has the one key it always has.

const FIXED_KEY = new Set([
  'Cost.tsx:statusQuery', // ['cluster', 'cost-status']
  'security/PolicyReports.tsx:statusQuery', // ['cluster', 'policyreports', 'status']
  'gpu/gpu-dashboard/useGPUDashboardData.ts:dashboardQuery', // ['gpu', 'dashboard', 'dra-publication']
  'admin-users/useAdminUserData.ts:usersQuery', // ['admin-users', 'all']
  'account/OAuthGrantsSection.tsx:grantsQuery', // ['oauth', 'grants']
])

const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []
})

// the arguments of each call of `name` in a source text, whatever its type arguments and line breaks
function callsOf(text: string, name: string): string[][] {
  const calls: string[][] = []
  for (const m of text.matchAll(new RegExp(`\\b${name}(?:<[^()]*?>)?\\(`, 'g'))) {
    let depth = 1
    let at = m.index! + m[0].length
    const args: string[] = []
    let from = at
    for (; at < text.length && depth > 0; at++) {
      const c = text[at]
      if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) depth--
      else if (c === ',' && depth === 1) { args.push(text.slice(from, at).trim()); from = at + 1 }
    }
    const last = text.slice(from, at - 1).trim()
    if (last) args.push(last)
    calls.push(args)
  }
  return calls
}

describe('every useHeldRead of a read that has more than one key names it', () => {
  it('has a second argument or is listed with its one key', () => {
    const src = join(__dirname, '..')
    const pages = join(src, 'pages')
    const bare = walk(src).flatMap((f) => callsOf(readFileSync(f, 'utf8'), 'useHeldRead')
      .filter((args) => args.length === 1)
      .map((args) => ({ at: f.slice(pages.length + 1), arg: args[0] })))
    const unlisted = bare.filter((b) => ![...FIXED_KEY].some((k) => b.at === k.split(':')[0] && (!k.includes(':') || b.arg === k.split(':')[1])))
    expect(unlisted).toEqual([])
  }, 60_000) // reads every source file: half a second alone, past 5 s beside the rest of the suite

  it('lists a file with the one query it reads, so another bare call in it is not let through', () => {
    const listed = [...FIXED_KEY]
    expect(listed.filter((k) => !k.includes(':'))).toEqual([])
  })

  it('sees a call whatever its form: a type argument, a line break, a call inside the argument', () => {
    expect(callsOf('const r = useHeldRead<Foo>(q)', 'useHeldRead')).toEqual([['q']])
    expect(callsOf('useHeldRead(\n  costQuery,\n)', 'useHeldRead')).toEqual([['costQuery']])
    expect(callsOf('useHeldRead(q.read, key(a, b))', 'useHeldRead')).toEqual([['q.read', 'key(a, b)']])
  })
})
