import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { refusedDownCache } from '@/services/refusedDown'
import { keepSameRead } from '@/utils/keepSameRead'

// AI Usage's reads of two date ranges are one read: a range the cluster refuses takes down the answers of the others, and
// a half-typed date then shows no usage of the range read before. That needs every range's key noted, not only the one
// held while a date is half typed.

const err = (status: number) => Object.assign(new Error(`s${status}`), { response: { status, data: { detail: `s${status}` } } })
const keyOf = (since: string) => ['admin-ai-usage', { since, until: '2026-12-20T00:00:00.000Z', group: 'user' }]
const fetchAs = (qc: QueryClient, key: unknown[], what: () => unknown) =>
  qc.fetchQuery({ queryKey: key, queryFn: async () => { const w = what(); if (typeof w === 'number') throw err(w); return w }, staleTime: 0 }).catch(() => undefined)

describe('AI Usage date ranges', () => {
  it('the page notes the range it reads on every render, not only while a date is half typed', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'pages', 'AdminAIUsage.tsx'), 'utf8')
    expect(source).toMatch(/const keepRange = keepSameRead\(usageKey, \['since', 'until'\]\)/)
    expect(source).not.toMatch(/\?\s*undefined\s*:\s*keepSameRead\(/)
  })

  it('a refusal of one range takes down the answer of the range read before it', async () => {
    const qc = new QueryClient({ queryCache: refusedDownCache(), defaultOptions: { queries: { retry: false } } })
    const a = keyOf('2026-12-01T00:00:00.000Z')
    const b = keyOf('2026-12-10T00:00:00.000Z')
    keepSameRead(a, ['since', 'until'])
    await fetchAs(qc, a, () => ({ rows: [{ key: 'old' }] }))
    keepSameRead(b, ['since', 'until'])
    await fetchAs(qc, b, () => 403)
    expect(qc.getQueryData(a)).toBeUndefined()
    // the date half typed: the previous read is B's, which has no answer, and A's is not given for it
    const held = keepSameRead(keyOf(''), ['since', 'until'])
    expect(held(qc.getQueryData(b), { queryKey: b })).toBeUndefined()
    expect(held(qc.getQueryData(a), { queryKey: a })).toBeUndefined()
  })
})
