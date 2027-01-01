import { afterEach, describe, expect, it, vi } from 'vitest'

// the real client and the window it reads at import
vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, location: { search: '', pathname: '/' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
})

import { AxiosError } from 'axios'
import { client } from '@/services/api/client'
import { readAppMap } from '../appMap/appMapRead'
import { readCalls } from './consoleReads'

// The App map, the Service map and the node graph panel read the Resource Graph's route: they wait for it as its screen does.
describe('how long a map of the calls waits for the graph', () => {
  const own = client.defaults.adapter
  afterEach(() => {
    client.defaults.adapter = own
    vi.useRealTimers()
  })

  const window = { start: '2027-01-01T00:00:00.000Z', end: '2027-01-01T01:00:00.000Z' }

  // a server that answers after `ms`, and the time limit axios ends a request at
  async function read<T>(ms: number, reader: () => Promise<T>): Promise<T> {
    vi.useFakeTimers()
    client.defaults.adapter = (config) => new Promise((resolve, reject) => {
      const limit = config.timeout || Infinity
      setTimeout(() => {
        if (ms < limit) resolve({ data: { calls: { available: true } }, status: 200, statusText: 'OK', headers: {}, config })
        else reject(new AxiosError(`timeout of ${limit}ms exceeded`, AxiosError.ECONNABORTED, config))
      }, Math.min(ms, limit))
    })
    const answer = reader()
    answer.catch(() => {})
    await vi.advanceTimersByTimeAsync(120_000)
    return answer
  }

  it('the read of the node graph panel and of the Service map takes an answer after 45 s, and none after 60 s', async () => {
    await expect(read(45_000, () => readCalls('self', 'shop', window))).resolves.toMatchObject({ available: true })
    await expect(read(61_000, () => readCalls('self', 'shop', window))).rejects.toThrow('timeout of 60000ms')
  })

  it('the read of the App map takes an answer after 45 s, and none after 60 s', async () => {
    await expect(read(45_000, () => readAppMap('self', 'shop', window))).resolves.toMatchObject({ calls: { available: true } })
    await expect(read(61_000, () => readAppMap('self', 'shop', window))).rejects.toThrow('timeout of 60000ms')
  })
})
