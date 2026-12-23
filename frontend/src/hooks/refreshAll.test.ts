import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { refreshAll, refreshList } from '@/hooks/useRefresh'
import { refusedDownCache } from '@/services/refusedDown'

// Policy Reports' Results tab: the summary and the results are read together, whatever the other answers.

const err = (status: number) => ({ response: { status, data: { detail: `s${status}` } }, message: 'x' })

describe("reads of one Refresh", () => {
  it('each is read though the first is refused, and the first failure is the Refresh\'s', async () => {
    const qc = new QueryClient({ queryCache: refusedDownCache() })
    qc.setQueryData(['summary'], { total: 3 })
    qc.setQueryData(['results'], [{ name: 'old-row' }])
    await expect(refreshAll([
      refreshList(qc, ['summary'], async () => { throw err(403) }),
      refreshList(qc, ['results'], async () => { throw err(403) }),
    ])).rejects.toMatchObject({ response: { status: 403 } })
    expect(qc.getQueryData(['summary'])).toBeUndefined()
    expect(qc.getQueryData(['results'])).toBeUndefined()
  })
  it("Policy Reports' Refresh reads the summary and the results through refreshAll, not one after the other", () => {
    const text = readFileSync(join(process.cwd(), 'src', 'pages', 'security', 'PolicyReports.tsx'), 'utf8')
    const at = text.indexOf('await refreshAll([')
    expect(at).toBeGreaterThan(-1)
    const call = text.slice(at, text.indexOf('])', at))
    expect(call).toContain("'summary'")
    expect(call).toContain('resultsKey')
    // no read of the two is awaited by itself beside it
    expect(text.match(/await refreshList\(/g) ?? []).toHaveLength(0)
  })
  it('nothing fails when every read works', async () => {
    const qc = new QueryClient()
    await expect(refreshAll([refreshList(qc, ['a'], async () => 1), refreshList(qc, ['b'], async () => 2)])).resolves.toBeUndefined()
    expect(qc.getQueryData(['b'])).toBe(2)
  })
})
