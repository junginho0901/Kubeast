import { describe, expect, it, vi } from 'vitest'

const posted = vi.hoisted(() => [] as unknown[][])
vi.mock('@/services/api/client', () => ({ client: { post: async (...args: unknown[]) => { posted.push(args); return { data: { say: 'ok' } } } } }))

import { postAssist, serverNotices, type AssistReply } from './postAssist'

const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } })
const reply = { say: 'ok' } as AssistReply
const body = { task: 'write_query', text: 't', facts: { namespace: 'shop' }, namespaces: ['a'], namespaces_truncated: true, namespace_label: 'ns', other_stores: {} }

function server(...answers: (Error | AssistReply)[]) {
  const sent: object[] = []
  const via = async (b: object) => {
    sent.push(b)
    const a = answers[sent.length - 1]
    if (a instanceof Error) throw a
    return a
  }
  return { sent, via }
}

describe('one screen-assist request', () => {
  it('goes to the route with the cluster in the header', async () => {
    await expect(postAssist({ task: 'adjust' }, { cluster: 'c1' })).resolves.toEqual({ say: 'ok' })
    expect(posted).toEqual([['/ai/screen-assist', { task: 'adjust' }, { headers: { 'X-Cluster-Name': 'c1' }, timeout: 90_000 }]])
  })

  it('is sent once more without the newer fields when an older server answers 422', async () => {
    const s = server(refused(422), reply)
    await expect(postAssist(body, { cluster: 'c1', via: s.via })).resolves.toBe(reply)
    expect(s.sent).toEqual([body, { task: 'write_query', text: 't' }])
    expect(body.facts).toBeDefined()
  })

  it('is not sent a third time', async () => {
    const s = server(refused(422), refused(422), reply)
    await expect(postAssist(body, { cluster: 'c1', via: s.via })).rejects.toThrow('422')
    expect(s.sent).toHaveLength(2)
  })

  it('is sent once for another failure, or a 422 with nothing to leave out', async () => {
    for (const [asked, status] of [[body, 500], [body, 429], [{ task: 'adjust' }, 422]] as const) {
      const s = server(refused(status), reply)
      await expect(postAssist(asked, { cluster: 'c1', via: s.via })).rejects.toThrow(String(status))
      expect(s.sent).toHaveLength(1)
    }
  })

  it('gives the notices of an answer, the cut one first', () => {
    expect(serverNotices({ cut: true, notices: [{ id: 'list_cut' }] } as AssistReply)).toEqual([{ id: 'cut' }, { id: 'list_cut' }])
    expect(serverNotices(reply)).toEqual([])
  })
})
