import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Code that writes a read's answer into the query cache by hand (`setQueryData`) makes a refused read no error of the
// query: the cache's takedown (services/refusedDown) never sees the 403 and the held rows stay. A Refresh reads through
// refreshList, which is the query's own read. Each place in src/ that writes the cache is listed here with why it
// does not swallow a failed read; a new one has to be added, and answer for the same.

const ALLOWED: Record<string, { count: number; why: string }> = {
  'pages/Login.tsx': { count: 1, why: 'the answer of the sign-in itself (/auth/me just read), no read that failed' },
  'pages/admin/ClusterAlerting.tsx': { count: 1, why: 'the answer of the save of a cluster\'s alerting targets, which ran' },
  'pages/alerts/IncidentList.tsx': { count: 1, why: 'the answer of a mutation (accept, reject, close), which ran' },
  'pages/alerts/AlertInbox.tsx': { count: 2, why: 'the answers of the mutations save and investigate, which ran' },
  'pages/alerts/engine/PoliciesTab.tsx': { count: 1, why: 'the answer of the mutation save, which ran' },
  'pages/custom-resources/CustomResourceInstances.tsx': { count: 1, why: 'rows copied from the query of the kind just read; nothing is written when it holds no data' },
  'pages/ai-chat/hooks/useSessionMutations.ts': { count: 1, why: 'puts back the list a failed mutation had optimistically changed' },
  'modules/dashboards/ProvisioningTab.tsx': { count: 1, why: 'the answer of the mutation that reads the files again, which ran; a refused one writes nothing' },
  'components/AnswerFeedback.tsx': { count: 1, why: 'the notes of the answer just saved by the mutation, which ran' },
  'components/resource-detail/useDrawerFollowsObject.ts': { count: 2, why: 'a watch frame of the object applied to the answer held; no read is swallowed' },
  'services/useHelmWatchList.ts': { count: 2, why: 'watch frames applied to the list held; the list read itself stays the query\'s' },
  'services/useKubeWatchList.ts': { count: 3, why: 'watch frames applied to the list held; the list read itself stays the query\'s' },
}

const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []
})

// the text of each `setQueryData(…)` call, whatever its type arguments and line breaks, comment lines left out
function setQueryDataCalls(text: string): string[] {
  const code = text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const calls: string[] = []
  for (const m of code.matchAll(/\bsetQueryData(?:<[^()]*?>)?\(/g)) {
    let depth = 1
    let at = m.index! + m[0].length
    const from = at
    for (; at < code.length && depth > 0; at++) {
      if ('([{'.includes(code[at])) depth++
      else if (')]}'.includes(code[at])) depth--
    }
    calls.push(code.slice(from, at - 1))
  }
  return calls
}

describe('what writes the query cache by hand in src/', () => {
  const src = join(__dirname, '..')
  const files = walk(src).map((f) => ({ at: f.slice(src.length + 1), calls: setQueryDataCalls(readFileSync(f, 'utf8')) })).filter((f) => f.calls.length > 0)

  it('only the listed places do, as often as listed', () => {
    expect(Object.fromEntries(files.map((f) => [f.at, f.calls.length]))).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.count])))
  })

  it('and none writes the answer of an await it read itself, on one line or over several', () => {
    expect(files.flatMap((f) => f.calls.filter((c) => /\bawait\b/.test(c)).map(() => f.at))).toEqual([])
  })

  it('sees a call whatever its form', () => {
    expect(setQueryDataCalls('qc.setQueryData<X>(key,\n  await read())')).toHaveLength(1)
    expect(setQueryDataCalls('// qc.setQueryData(key, await read())')).toEqual([])
  })
})
