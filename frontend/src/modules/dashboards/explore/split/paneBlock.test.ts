import { describe, expect, it } from 'vitest'
import { paneBlock } from './paneBlock'

const ok = { standing: 'ok' as const, logStore: 'loki' as const, traceStore: 'tempo' }

describe('when the second pane reads nothing', () => {
  it('reads on a store that stands', () => {
    expect(paneBlock('prometheus', 'up', ok)).toBe('')
    expect(paneBlock('loki', '{a="b"}', ok)).toBe('')
  })
  it('does not read a store the cluster lacks or the person may not read', () => {
    expect(paneBlock('tempo', '{}', { ...ok, standing: 'missing' })).toBe('missing')
  })
  it('does not read a log store that is not the cluster\'s', () => {
    expect(paneBlock('victorialogs', '{a="b"}', ok)).toBe('otherLogStore')
  })
  it('waits for, or gives up on, a store kind it does not know', () => {
    expect(paneBlock('loki', '{}', { ...ok, logStore: null })).toBe('waited')
    expect(paneBlock('loki', '{}', { ...ok, logStore: 'unreadable' })).toBe('unreadable')
    expect(paneBlock('tempo', '{}', { ...ok, traceStore: 'unreadable' })).toBe('unreadable')
    expect(paneBlock('prometheus', 'up', { ...ok, standing: 'wait' })).toBe('waited')
  })
  it('does not send TraceQL metrics to Jaeger', () => {
    expect(paneBlock('tempo', '{ } | rate()', { ...ok, traceStore: 'jaeger' })).toBe('jaeger')
    expect(paneBlock('tempo', '{ }', { ...ok, traceStore: 'jaeger' })).toBe('')
  })
})
