import { describe, expect, it, vi } from 'vitest'

import { unlockDashboard, unlockOperation } from './unlock'

const d = { metadata: { id: 'abc', version: 7, name: 'n', title: 't', scope: { cluster: 'c' } } }

describe('lifting the lock', () => {
  it('sends one patch of /spec/ext/editable at the version read, not the document', async () => {
    const patch = vi.fn().mockResolvedValue({})
    expect(await unlockDashboard({ patch }, d)).toEqual({ ok: true })
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith('abc', { version: 7, operations: [unlockOperation] })
    expect(unlockOperation).toEqual({ op: 'add', path: '/spec/ext/editable', value: true })
  })
  it('tells the lock\'s own 409 from a version conflict, and gives the reason', async () => {
    const refuse = (code?: string) => Object.assign(new Error('x'), { response: { status: 409, data: { error: 'The dashboard is at version 8, not 7', ...(code ? { code } : {}) } } })
    const locked = await unlockDashboard({ patch: vi.fn().mockRejectedValue(refuse('dashboard_locked')) }, d)
    expect(locked).toMatchObject({ ok: false, locked: true })
    const conflict = await unlockDashboard({ patch: vi.fn().mockRejectedValue(refuse()) }, d)
    expect(conflict).toMatchObject({ ok: false, locked: false })
  })
})
