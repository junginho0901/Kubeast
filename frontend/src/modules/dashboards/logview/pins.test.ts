import { describe, expect, it, vi } from 'vitest'

import type { LogSearchLine } from '@/services/api/types'
import { MAX_PINS, canWritePins, pinnedLabels, pinnedValues, setsOf, withPin, writePin, type PinItem } from './pins'

const line = (namespace: string, text = 'x'): LogSearchLine => ({ ts: '2026-12-01T00:00:00Z', line: text, namespace, pod: 'p', container: 'c' } as LogSearchLine)
const item = (id: string, owner: string, visibility: 'private' | 'shared', pins: PinItem['state']['pins']): PinItem => ({ id, owner_user_id: owner, visibility, state: { pins } })

describe('log pins', () => {
  it('shows a pinned value with 0 lines when none of the lines read holds it, the own set first, no value twice', () => {
    const sets = setsOf([item('s', 'other', 'shared', [{ field: 'namespace', value: 'web' }, { field: 'namespace', value: 'gone' }]), item('m', 'me', 'private', [{ field: 'namespace', value: 'web' }, { field: 'json.level' }])], 'me')
    const rows = pinnedValues(sets, [line('web'), line('web'), line('db')], ['other', 'other', 'other'])
    expect(rows).toEqual([
      { field: 'namespace', value: 'web', count: 2, kind: 'mine' },
      { field: 'namespace', value: 'gone', count: 0, kind: 'shared' },
    ])
    expect(pinnedLabels(sets)).toEqual(['json.level'])
  })

  it('keeps another person\'s private set out and marks only the caller\'s own sets', () => {
    const sets = setsOf([item('a', 'other', 'private', [{ field: 'pod', value: 'secret' }]), item('b', 'me', 'shared', [{ field: 'pod', value: 'a' }]), item('c', 'other', 'shared', [])], 'me')
    expect(sets.mine).toBeUndefined()
    expect(sets.shared.map((s) => [s.id, s.own])).toEqual([['b', true], ['c', false]])
  })

  it('adds, removes and stops at the limit', () => {
    expect(withPin([], { field: 'pod', value: 'a' }, true)).toEqual([{ field: 'pod', value: 'a' }])
    expect(withPin([{ field: 'pod', value: 'a' }, { field: 'pod' }], { field: 'pod', value: 'a' }, false)).toEqual([{ field: 'pod' }])
    const full = Array.from({ length: MAX_PINS }, (_, i) => ({ field: 'pod' as const, value: String(i) }))
    expect(withPin(full, { field: 'pod', value: 'new' }, true)).toBeNull()
    expect(withPin(full, { field: 'pod', value: '1' }, true)).toHaveLength(MAX_PINS)
  })

  it('reads the sets again, then makes, changes or removes the one set', async () => {
    const api = { pinsList: vi.fn(), create: vi.fn().mockResolvedValue({}), update: vi.fn().mockResolvedValue({}), remove: vi.fn().mockResolvedValue(undefined) }
    api.pinsList.mockResolvedValueOnce({ items: [] })
    expect(await writePin(api, 'c1', 'me', 'shared', { field: 'pod', value: 'a' }, true)).toEqual({ ok: true })
    expect(api.create).toHaveBeenCalledWith({ cluster: 'c1', signal: 'logs', title: 'log-pins:shared', visibility: 'shared', state: { pins: [{ field: 'pod', value: 'a' }] } })
    api.pinsList.mockResolvedValueOnce({ items: [item('m', 'me', 'private', [{ field: 'pod', value: 'a' }]), item('o', 'other', 'shared', [{ field: 'pod', value: 'z' }])] })
    await writePin(api, 'c1', 'me', 'mine', { field: 'pod', value: 'b' }, true)
    expect(api.update).toHaveBeenCalledWith('m', { state: { pins: [{ field: 'pod', value: 'a' }, { field: 'pod', value: 'b' }] } })
    api.pinsList.mockResolvedValueOnce({ items: [item('m', 'me', 'private', [{ field: 'pod', value: 'a' }])] })
    await writePin(api, 'c1', 'me', 'mine', { field: 'pod', value: 'a' }, false)
    expect(api.remove).toHaveBeenCalledWith('m')
    // another's shared set is never the one written
    api.pinsList.mockResolvedValueOnce({ items: [item('o', 'other', 'shared', [])] })
    await writePin(api, 'c1', 'me', 'shared', { field: 'pod', value: 'q' }, true)
    expect(api.create).toHaveBeenCalledTimes(2)
  })

  it('says why a write failed and that the set is full', async () => {
    const api = { pinsList: vi.fn().mockRejectedValue({ response: { data: { detail: 'You do not hold write' } } }), create: vi.fn(), update: vi.fn(), remove: vi.fn() }
    expect(await writePin(api, 'c1', 'me', 'mine', { field: 'pod' }, true)).toEqual({ ok: false, reason: 'You do not hold write' })
    const full = Array.from({ length: MAX_PINS }, (_, i) => ({ field: 'pod' as const, value: String(i) }))
    api.pinsList.mockResolvedValue({ items: [item('m', 'me', 'private', full)] })
    expect(await writePin(api, 'c1', 'me', 'mine', { field: 'pod', value: 'x' }, true)).toMatchObject({ ok: false, full: true })
  })
})

describe('who gets the pin buttons', () => {
  it('is a person who may write, holds no namespace limit and is known', () => {
    expect(canWritePins(true, false, 'me')).toBe(true)
    expect(canWritePins(true, false, '')).toBe(false)
    expect(canWritePins(true, true, 'me')).toBe(false)
    expect(canWritePins(false, false, 'me')).toBe(false)
  })
})
