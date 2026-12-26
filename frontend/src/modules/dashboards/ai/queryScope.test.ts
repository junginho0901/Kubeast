import { describe, expect, it } from 'vitest'
import type { ObsSources } from '@/utils/obsSources'
import { otherSignals } from './queryScope'

const obs = (over: Record<string, unknown> = {}) =>
  ({ write: 'on', metrics: { state: 'on' }, logs: { state: 'on', readable: true, stores: ['loki'] }, traces: { state: 'off', readable: true }, ...over }) as unknown as ObsSources

describe('the other kinds of data that can be asked for', () => {
  it('lists them beside the store\'s own', () => {
    expect(otherSignals(obs(), 'prometheus')).toEqual(['logs'])
  })

  it('says nothing while a state or the permission to ask is not known', () => {
    expect(otherSignals(obs({ logs: { state: 'unknown', stores: [] } }), 'prometheus')).toBeUndefined()
    expect(otherSignals(obs({ write: 'unknown' }), 'prometheus')).toBeUndefined()
  })
})
