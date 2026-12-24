import { describe, expect, it } from 'vitest'
import { parseMerged, parsePodEnd, parsePods, parseRefusal, parseSingle, streamUrl } from './logStream'

describe('a followed log\'s address', () => {
  it('names one pod\'s stream with its container, tail, period and cluster', () => {
    expect(streamUrl({ namespace: 'shop', pod: 'web-0', container: 'app', tailLines: 100, sinceSeconds: 0 })).toBe(
      '/api/v1/cluster/namespaces/shop/pods/web-0/logs/stream?container=app&tail_lines=100',
    )
    expect(streamUrl({ namespace: 'shop', pod: 'web-0', container: 'app', tailLines: 500, sinceSeconds: 900, clusterId: 'c 1' })).toBe(
      '/api/v1/cluster/namespaces/shop/pods/web-0/logs/stream?container=app&tail_lines=500&since_seconds=900&cluster=c%201',
    )
  })
  it('names a workload\'s merged stream and the pods chosen', () => {
    expect(streamUrl({ namespace: 'shop', workload: { kind: 'Deployment', name: 'web' }, container: 'app', tailLines: 100, sinceSeconds: 0, pods: ['web-1', 'web-2'] })).toBe(
      '/api/v1/cluster/namespaces/shop/workloads/Deployment/web/logs/stream?container=app&tail_lines=100&pods=web-1,web-2',
    )
  })
})

describe('the messages of a stream', () => {
  it('reads one pod\'s line: the stamp, then the text; no stamp is all text', () => {
    expect(parseSingle('2026-12-19T10:00:00.123456789Z hello world')).toEqual({ pod: 0, stamp: '2026-12-19T10:00:00.123456789Z', text: 'hello world' })
    expect(parseSingle('not a stamp here')).toEqual({ pod: 0, stamp: '-', text: 'not a stamp here' })
  })
  it('reads a merged line: pod index, place, stamp, text with its own spaces', () => {
    expect(parseMerged('2 7 2026-12-19T10:00:00Z a  b')).toEqual({ pod: 2, stamp: '2026-12-19T10:00:00Z', text: 'a  b' })
    expect(parseMerged('0 0 - raw text')).toEqual({ pod: 0, stamp: '-', text: 'raw text' })
    expect(parseMerged('garbage')).toBeNull()
  })
  it('reads the events that name pods, end them and refuse', () => {
    expect(parsePods('{"pods":[{"i":0,"name":"a"}],"total":34,"all":["a","b"]}')).toEqual({ pods: [{ i: 0, name: 'a' }], total: 34, all: ['a', 'b'] })
    expect(parsePods('nope')).toBeNull()
    expect(parsePodEnd('{"i":1,"state":"failed","reason":"x"}')).toEqual({ i: 1, state: 'failed', reason: 'x' })
    expect(parseRefusal('{"status":403,"reason":"forbidden"}')).toEqual({ status: 403, reason: 'forbidden' })
    expect(parseRefusal('{}')).toBeNull()
  })
})
