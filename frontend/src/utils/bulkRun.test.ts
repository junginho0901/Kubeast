import { describe, expect, it } from 'vitest'

import { BULK_CONCURRENCY, classifyFailure, failuresFirst, runBulk, tally, type BulkRow } from './bulkRun'

const http = (status: number, detail = `refused ${status}`) => ({ response: { status, data: { detail } }, message: `Request failed with status code ${status}` })

function collect(n: number) {
  const rows: BulkRow[] = Array.from({ length: n }, () => ({ state: 'waiting' }))
  return { rows, onRow: (i: number, row: BulkRow) => { rows[i] = row } }
}

describe('runBulk', () => {
  it('never has more than 5 requests out at once and sends each item once', async () => {
    const { rows, onRow } = collect(23)
    let out = 0
    let peak = 0
    const sent: number[] = []
    await runBulk(Array.from({ length: 23 }, (_, i) => i), async (i) => {
      out++
      peak = Math.max(peak, out)
      sent.push(i)
      await new Promise((r) => setTimeout(r, 2))
      out--
    }, { onRow })
    expect(peak).toBe(BULK_CONCURRENCY)
    expect([...sent].sort((a, b) => a - b)).toEqual(Array.from({ length: 23 }, (_, i) => i))
    expect(rows.every((r) => r.state === 'done')).toBe(true)
  })

  it('keeps the failure of one row to that row and says why, as the server said it', async () => {
    const { rows, onRow } = collect(4)
    const stopped = await runBulk(['a', 'b', 'c', 'd'], async (n) => {
      if (n === 'b') throw http(403, 'you may not delete pods in kube-system')
      if (n === 'c') throw http(409, 'This pod was replaced after you chose it')
    }, { onRow })
    expect(stopped).toBeNull()
    expect(rows.map((r) => r.state)).toEqual(['done', 'failed', 'failed', 'done'])
    expect(rows[1].message).toBe('you may not delete pods in kube-system')
    expect(rows[2].message).toBe('This pod was replaced after you chose it')
  })

  it('reads a pod that is gone (404) as done and a 404 of anything else as a failure', async () => {
    const pods = collect(2)
    await runBulk([0, 1], async (i) => { if (i === 1) throw http(404, 'pods "x" not found') }, { onRow: pods.onRow, missingIsGone: true })
    expect(pods.rows.map((r) => r.state)).toEqual(['done', 'gone'])
    expect(tally(pods.rows).done).toBe(2)
    const jobs = collect(1)
    await runBulk([0], async () => { throw http(404, 'jobs "x" not found') }, { onRow: jobs.onRow })
    expect(jobs.rows[0].state).toBe('failed')
  })

  it('sends nothing more after a 401 or a 503 and says the rest was not sent', async () => {
    for (const status of [401, 503]) {
      const { rows, onRow } = collect(12)
      const sent: number[] = []
      const stopped = await runBulk(Array.from({ length: 12 }, (_, i) => i), async (i) => {
        sent.push(i)
        await new Promise((r) => setTimeout(r, 1))
        if (i === 2) throw http(status, 'audit unavailable')
      }, { onRow })
      expect(stopped).toBe('audit unavailable')
      expect(rows[2].state).toBe('failed')
      // the requests already out when it failed may finish; none starts after it
      expect(sent.length).toBeLessThan(12)
      for (let i = 0; i < 12; i++) if (!sent.includes(i)) expect(rows[i].state).toBe('notSent')
      expect(tally(rows).notSent).toBe(12 - sent.length)
    }
  })

  it('sends nothing more when the cluster refuses the credentials, and says the row failed', async () => {
    const { rows, onRow } = collect(12)
    const sent: number[] = []
    const stopped = await runBulk(Array.from({ length: 12 }, (_, i) => i), async (i) => {
      sent.push(i)
      await new Promise((r) => setTimeout(r, 1))
      throw { response: { status: 502, data: { detail: 'refused credentials', code: 'cluster_credentials_refused' } } }
    }, { onRow })
    expect(stopped).toBe('refused credentials')
    expect(rows[0].state).toBe('failed')
    expect(sent.length).toBeLessThan(12)
    expect(tally(rows).noAnswer).toBe(0)
    expect(tally(rows).notSent).toBe(12 - sent.length)
  })

  it('stops on Stop: what was sent finishes, the rest is not sent', async () => {
    const { rows, onRow } = collect(10)
    let stop: string | null = null
    const sent: number[] = []
    await runBulk(Array.from({ length: 10 }, (_, i) => i), async (i) => {
      sent.push(i)
      if (sent.length === 3) stop = 'Stopped'
      await new Promise((r) => setTimeout(r, 1))
    }, { onRow, shouldStop: () => stop })
    expect(sent.length).toBeGreaterThanOrEqual(3)
    expect(sent.length).toBeLessThan(10)
    expect(rows.filter((r) => r.state === 'done')).toHaveLength(sent.length)
    expect(rows.filter((r) => r.state === 'notSent')).toHaveLength(10 - sent.length)
  })

  it('tells a request that got no answer from a failure: it may have been done', async () => {
    const { rows, onRow } = collect(2)
    await runBulk([0, 1], async (i) => { if (i === 1) throw new Error('timeout of 30000ms exceeded') }, { onRow })
    expect(rows.map((r) => r.state)).toEqual(['done', 'noAnswer'])
    expect(tally(rows)).toEqual({ total: 2, done: 1, failed: 0, noAnswer: 1, notSent: 0 })
  })

  it('lists failures first, then rows with no answer, then not sent, then the rest in their own order', () => {
    const rows: BulkRow[] = [{ state: 'done' }, { state: 'notSent' }, { state: 'failed' }, { state: 'noAnswer' }, { state: 'gone' }, { state: 'failed' }]
    expect(failuresFirst(rows)).toEqual([2, 5, 3, 1, 0, 4])
  })
})

describe('classifyFailure', () => {
  it('stops only on 401 and 503', () => {
    expect([200, 401, 403, 404, 409, 422, 500, 502, 503].map((s) => classifyFailure(http(s)).stop)).toEqual([false, true, false, false, false, false, false, false, true])
  })
})

it('does not count a row as already gone when the 404 says the cluster is gone', () => {
  const err = { response: { status: 404, data: { detail: 'cluster not found' } } }
  expect(classifyFailure(err, { missingIsGone: true }).state).toBe('failed')
})
