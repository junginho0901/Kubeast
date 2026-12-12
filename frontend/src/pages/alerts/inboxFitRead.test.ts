import { describe, expect, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import source from './AlertInbox.tsx?raw'
import { serverPageRead } from '@/utils/fitServerPage'
import { askRefusedOnReturn, everyUntilRefused } from '@/services/queryDefaults'

// The inbox's rows per page is measured from the table's height, which can waver by a row (7, 8, 7, 8) while the rows
// are drawn. A refused (403) read is not asked again for the same read, but another key is another read: under Fit
// the count stays out of the first page's key.

const refusal = Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } })
const filter = { status: '', severity: '', mine: false, open: false, q: '' }
const keyAt = (rows: number) => ['alert-inbox', 'list', 'self', { ...filter, ...serverPageRead(1, rows, true) }]

describe('the Alerts inbox first page under Fit', () => {
  it('reads the same key at every row count the table wavers between', () => {
    const keys = [12, 10, 7, 8, 7, 8, 7, 8, 7].map((rows) => JSON.stringify(keyAt(rows)))
    expect(new Set(keys).size).toBe(1)
  })

  it('asks a refused read once while the count wavers, and not again on a timer or a return to the tab', async () => {
    const qc = new QueryClient()
    let asked = 0
    const ask = (rows: number) => qc.fetchQuery({
      queryKey: keyAt(rows), staleTime: Infinity, retry: false,
      queryFn: async () => { asked++; throw refusal },
    }).catch(() => undefined)
    for (const rows of [12, 10, 7, 8, 7, 8, 7, 8, 7]) {
      // a read with an answer or a refusal on record is the one the page stands on; only an unknown key is asked
      if (qc.getQueryState(keyAt(rows))?.status !== 'error') await ask(rows)
    }
    expect(asked).toBe(1)
    expect(everyUntilRefused(30_000)({ state: { error: refusal } })).toBe(false)
    expect(askRefusedOnReturn({ state: { error: refusal, errorUpdatedAt: Date.now() } })).toBe(false)
  })

  it('is what the page reads', () => {
    expect(source).toContain('...serverPageRead(page, rowsPerPage, fit)')
    expect(source).not.toContain('limit: rowsPerPage, offset')
  })
})
