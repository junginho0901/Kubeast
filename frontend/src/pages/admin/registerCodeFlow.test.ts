import { describe, expect, it } from 'vitest'

import type { RegisterCodeView } from '@/services/api/clusters'
import {
  canRegister, initialState, mayMakeCode, reduce, refusalKey, scriptCommand, shouldPoll, truncateText, TEXT_MAX,
  type FlowEvent, type FlowState,
} from './registerCodeFlow'

// The CLI tab's state machine. The point held here: a received server is registered by a press of the button and by nothing
// else, again for every receive, and the code is in a command only as an environment variable.

const made = { id: 'id1', code: 'kbr_AbC-123_x', display_name: 'prod', expires_at: '2026-12-15T10:15:00Z', ttl_minutes: 15 }
const view = (over: Partial<RegisterCodeView> = {}): RegisterCodeView => ({ id: 'id1', display_name: 'prod', state: 'waiting', expires_at: made.expires_at, ...over })
const run = (...events: FlowEvent[]): FlowState => events.reduce(reduce, initialState)
const poll = (over: Partial<RegisterCodeView>, at = '2026-12-15T10:01:00Z'): FlowEvent => ({ type: 'polled', view: view(over), at })

describe('a code from making to a registered cluster', () => {
  it('is waiting once made, holds the code and cannot be registered yet', () => {
    const s = run({ type: 'making' }, { type: 'made', made })
    expect(s.phase).toBe('waiting')
    expect(s.code).toBe('kbr_AbC-123_x')
    expect(canRegister(s)).toBe(false)
    expect(shouldPoll(s)).toBe(true)
    expect(mayMakeCode(s)).toBe(false)
  })

  it('shows the host that came and lets the button be pressed, but starts nothing itself', () => {
    const s = run({ type: 'made', made }, poll({ state: 'received', server_host: 'api.example:6443' }))
    expect(s.phase).toBe('received')
    expect(s.serverHost).toBe('api.example:6443')
    expect(s.receivedAt).toBe('2026-12-15T10:01:00Z')
    expect(canRegister(s)).toBe(true)
    expect(s.submitting).toBe(false)
    // a later poll of the same host leaves it as it is: still not submitting
    expect(run({ type: 'made', made }, poll({ state: 'received', server_host: 'api.example:6443' }), poll({ state: 'received', server_host: 'api.example:6443' }, '2026-12-15T10:01:03Z')).submitting).toBe(false)
  })

  it('disables the button while a press is on its way and reads no poll meanwhile', () => {
    const s = run({ type: 'made', made }, poll({ state: 'received', server_host: 'h' }), { type: 'pressed' }, poll({ state: 'waiting' }))
    expect(s.submitting).toBe(true)
    expect(s.phase).toBe('received')
    expect(canRegister(s)).toBe(false)
    expect(reduce(s, { type: 'pressed' })).toBe(s)
  })

  it('is registered once the press is accepted, and the code is let go', () => {
    const s = run({ type: 'made', made }, poll({ state: 'received', server_host: 'h' }), { type: 'pressed' }, { type: 'registered', clusterId: 'prod' })
    expect(s.phase).toBe('registered')
    expect(s.clusterId).toBe('prod')
    expect(s.code).toBe('')
    expect(shouldPoll(s)).toBe(false)
  })

  it('takes the registered answer of a poll too, which names the state only', () => {
    const s = run({ type: 'made', made }, poll({ state: 'registered', display_name: undefined }))
    expect(s).toMatchObject({ phase: 'registered', madeName: 'prod', code: '' })
    expect(shouldPoll(s)).toBe(false)
  })

  it('keeps the name the code was made for, and counts polls that got no answer until one does', () => {
    let s = run({ type: 'made', made: { ...made, display_name: 'prod-seoul' } })
    expect(s.madeName).toBe('prod-seoul')
    s = run({ type: 'made', made }, { type: 'pollFailed' }, { type: 'pollFailed' })
    expect(s.pollFailures).toBe(2)
    expect(reduce(s, poll({ state: 'waiting' })).pollFailures).toBe(0)
    expect(reduce(initialState, { type: 'pollFailed' }).pollFailures).toBe(0)
  })

  it('ends at the code\'s time for a code that waits, was received or failed, and not for one being registered or pressed', () => {
    for (const phase of [poll({ state: 'waiting' }), poll({ state: 'received', server_host: 'h' }), poll({ state: 'failed', failure: 'x' })]) {
      const s = run({ type: 'made', made }, phase, { type: 'timeUp' })
      expect(s.phase).toBe('expired')
      expect(s.code).toBe('')
      expect(mayMakeCode(s)).toBe(true)
    }
    const under = run({ type: 'made', made }, poll({ state: 'registering' }))
    expect(reduce(under, { type: 'timeUp' })).toBe(under)
    const pressed = run({ type: 'made', made }, poll({ state: 'received', server_host: 'h' }), { type: 'pressed' })
    expect(reduce(pressed, { type: 'timeUp' })).toBe(pressed)
    expect(reduce(initialState, { type: 'timeUp' })).toBe(initialState)
  })

  it('ends at expired, with the code let go and a new one allowed', () => {
    const s = run({ type: 'made', made }, poll({ state: 'expired' }))
    expect(s.phase).toBe('expired')
    expect(s.code).toBe('')
    expect(shouldPoll(s)).toBe(false)
    expect(mayMakeCode(s)).toBe(true)
  })

  it('shows registering as under way and makes no new code meanwhile', () => {
    const s = run({ type: 'made', made }, poll({ state: 'received', server_host: 'h' }), poll({ state: 'registering' }))
    expect(s.phase).toBe('registering')
    expect(mayMakeCode(s)).toBe(false)
    expect(canRegister(s)).toBe(false)
  })
})

describe('a failed try and the receive after it', () => {
  const failedOnce = [{ type: 'made', made }, poll({ state: 'received', server_host: 'a.example:6443' }), { type: 'pressed' }, { type: 'refused', status: 500, problem: 'x' }, poll({ state: 'failed', failure: 'Kubeast could not reach https://127.0.0.1:6443' }, '2026-12-15T10:02:00Z')] as FlowEvent[]

  it('keeps the failure and waits for the script to hand over again', () => {
    const s = run(...failedOnce)
    expect(s.phase).toBe('failed')
    expect(s.failure).toContain('could not reach')
    expect(canRegister(s)).toBe(false)
    expect(shouldPoll(s)).toBe(true)
  })

  it('needs the button again for the new receive, and marks a server that is not the earlier one', () => {
    const s = run(...failedOnce, poll({ state: 'received', server_host: 'b.example:6443' }, '2026-12-15T10:03:00Z'))
    expect(s.phase).toBe('received')
    expect(canRegister(s)).toBe(true)
    expect(s.submitting).toBe(false)
    expect(s.hostChanged).toBe(true)
    expect(s.earlierHost).toBe('a.example:6443')
    expect(s.receivedAt).toBe('2026-12-15T10:03:00Z')
  })

  it('does not mark the same server received again', () => {
    const s = run(...failedOnce, poll({ state: 'received', server_host: 'a.example:6443' }, '2026-12-15T10:03:00Z'))
    expect(s.hostChanged).toBe(false)
    expect(canRegister(s)).toBe(true)
  })

  it('keeps the window in the received state after a refusal that is not the code\'s end, so the button can be pressed again', () => {
    const s = run({ type: 'made', made }, poll({ state: 'received', server_host: 'h' }), { type: 'pressed' }, { type: 'refused', status: 500, problem: 'boom' })
    expect(s.phase).toBe('received')
    expect(s.problem).toBe('boom')
    expect(canRegister(s)).toBe(true)
  })
})

describe('losing the code', () => {
  it('is an error when the server no longer knows it, and a new one may be made', () => {
    const s = run({ type: 'made', made }, { type: 'pollGone' })
    expect(s.phase).toBe('error')
    expect(shouldPoll(s)).toBe(false)
    expect(mayMakeCode(s)).toBe(true)
  })

  it('is an error that keeps the reason when the code could not be made', () => {
    expect(run({ type: 'making' }, { type: 'makeFailed', problem: 'forbidden' })).toMatchObject({ phase: 'error', problem: 'forbidden' })
  })
})

describe('what the window writes of what the server sent', () => {
  it('cuts a long server host or failure', () => {
    expect(truncateText('a'.repeat(TEXT_MAX + 50)).length).toBe(TEXT_MAX + 1)
    expect(truncateText('short')).toBe('short')
    expect(truncateText(undefined)).toBe('')
  })

  it('says why a press was refused by its status', () => {
    expect(refusalKey(409).key).toBe('cluster.register.cli.refused409')
    expect(refusalKey(410).key).toBe('cluster.register.cli.refused410')
    expect(refusalKey(404).key).toBe('cluster.register.cli.refused404')
    expect(refusalKey(500).key).toBe('cluster.register.cli.refusedOther')
  })
})

describe('the command', () => {
  it('passes the code in an environment variable and never as an argument', () => {
    const cmd = scriptCommand('https://kubeast.example.com', 'kbr_AbC-123_x', 'prod-seoul') ?? ''
    const lines = cmd.split('\n')
    expect(lines[0]).toBe('curl -fsSLo kubeast-cluster-add.sh https://kubeast.example.com/downloads/kubeast-cluster-add.sh')
    expect(lines[1]).toBe('KUBEAST_REGISTER_CODE=kbr_AbC-123_x bash kubeast-cluster-add.sh --url https://kubeast.example.com --context prod-seoul')
    expect(cmd).not.toContain('--code')
    expect(lines[0]).not.toContain('kbr_')
  })

  it('is nothing for a code or address of a shape the script does not take', () => {
    expect(scriptCommand('https://k.example', 'kbr_x; rm -rf /', 'c')).toBeNull()
    expect(scriptCommand('https://k.example', 'abc', 'c')).toBeNull()
    expect(scriptCommand('javascript:alert(1)', 'kbr_x', 'c')).toBeNull()
    expect(scriptCommand('https://k.example/x y', 'kbr_x', 'c')).toBeNull()
  })

  it('leaves --context out where none is typed, so the line runs as pasted', () => {
    for (const none of ['', '   ']) {
      const cmd = scriptCommand('https://k.example', 'kbr_x', none) ?? ''
      expect(cmd.split('\n')[1]).toBe('KUBEAST_REGISTER_CODE=kbr_x bash kubeast-cluster-add.sh --url https://k.example')
      expect(cmd).not.toContain('--context')
      expect(cmd).not.toContain('<')
    }
  })

  it('takes http only for localhost, as the script does', () => {
    expect(scriptCommand('http://localhost:5173', 'kbr_x', 'c')).toContain('--url http://localhost:5173')
    expect(scriptCommand('http://127.0.0.1:8000', 'kbr_x', 'c')).not.toBeNull()
    expect(scriptCommand('http://kubeast.example.com', 'kbr_x', 'c')).toBeNull()
    expect(scriptCommand('http://localhost.evil.example', 'kbr_x', 'c')).toBeNull()
  })

  it('lets the code go when the server no longer knows it', () => {
    expect(run({ type: 'made', made }, { type: 'pollGone' }).code).toBe('')
  })
})
