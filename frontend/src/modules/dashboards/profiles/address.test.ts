import { describe, expect, it } from 'vitest'

import { addressFilter, readProfilesAddress, writeProfilesAddress } from './address'

describe('addressFilter', () => {
  it('is empty for an address with neither', () => {
    expect(addressFilter(new URLSearchParams('from=now-1h'))).toEqual({ service: '', pod: '' })
  })
  it('takes the first value of service and pod, trimmed and no longer than the fields', () => {
    expect(addressFilter(new URLSearchParams('service= checkout &service=other&pod=checkout-7d9'))).toEqual({ service: 'checkout', pod: 'checkout-7d9' })
    expect(addressFilter(new URLSearchParams(`service=${'a'.repeat(300)}`)).service).toHaveLength(200)
  })
})

describe('profiles address', () => {
  const base = readProfilesAddress(new URLSearchParams(''))
  it('is the screen defaults for an address with none of it', () => {
    expect(base).toEqual({ source: '', type: '', service: '', pod: '', labels: [], view: 'both', valueMode: 'total', inverted: false, grouped: false, search: '', compare: false, bFrom: '', bTo: '', splitBy: '', valueA: '', valueB: '' })
  })
  it('round-trips every choice and keeps the range parameters', () => {
    const state = { ...base, source: 'main', type: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', service: 'checkout', pod: 'p-1', labels: ['env=prod', 'team=a'], view: 'flame' as const, valueMode: 'self' as const, inverted: true, grouped: true, search: 'main.', compare: true, bFrom: '2026-01-01T00:00:00.000Z', bTo: '2026-01-01T01:00:00.000Z', splitBy: 'pod', valueA: 'web-1', valueB: 'web-2' }
    const written = writeProfilesAddress(new URLSearchParams('from=now-6h&to=now&tz=UTC'), state)
    expect(written.get('from')).toBe('now-6h')
    expect(written.get('tz')).toBe('UTC')
    expect(readProfilesAddress(written)).toEqual(state)
  })
  it('leaves the defaults out of the address and drops the keys it wrote before', () => {
    const written = writeProfilesAddress(new URLSearchParams('from=now-1h&pview=table&pq=old&plabel=a%3Db'), base)
    expect(written.toString()).toBe('from=now-1h')
  })
  it('reads a label as the label box splits it, so each read label is one a Run would send', () => {
    expect(readProfilesAddress(new URLSearchParams('plabel=a%3Db%2Cc%3Dd')).labels).toEqual(['a=b', 'c=d'])
    expect(readProfilesAddress(new URLSearchParams('plabel=a%3Db%0Ac%3Dd&plabel=%3Dx')).labels).toEqual(['a=b', 'c=d'])
  })
  it('cuts the search and the second range to the length it reads when it writes them', () => {
    const written = writeProfilesAddress(new URLSearchParams(''), { ...base, search: 'q'.repeat(300), compare: true, bFrom: 'f'.repeat(300), bTo: 't'.repeat(300) })
    expect(written.get('pq')).toHaveLength(200)
    expect(written.get('pbfrom')).toHaveLength(200)
    expect(written.get('pbto')).toHaveLength(200)
  })
  it('reads a bad view, a bad label and a comparison without its second range as the defaults', () => {
    const read = readProfilesAddress(new URLSearchParams('pview=pie&plabel=nonsense&plabel=a%3Db&plabel=a%3Db&pcmp=1&pbfrom=x'))
    expect(read.view).toBe('both')
    expect(read.labels).toEqual(['a=b'])
    expect(read.compare).toBe(false)
  })
})

describe('profiles address: the split and the two values', () => {
  const base = readProfilesAddress(new URLSearchParams(''))
  it('names the label and the two values, and nothing is made of a value without its label or its pair', () => {
    expect(readProfilesAddress(new URLSearchParams('pby=pod&pa=web-1&pb=web-2'))).toMatchObject({ splitBy: 'pod', valueA: 'web-1', valueB: 'web-2' })
    expect(readProfilesAddress(new URLSearchParams('pa=web-1&pb=web-2'))).toMatchObject({ splitBy: '', valueA: '', valueB: '' })
    expect(readProfilesAddress(new URLSearchParams('pby=pod&pa=web-1'))).toMatchObject({ splitBy: 'pod', valueA: '', valueB: '' })
    expect(readProfilesAddress(new URLSearchParams('pby=pod&pa=web-1&pb=web-1'))).toMatchObject({ splitBy: 'pod', valueA: '', valueB: '' })
  })
  it('refuses a label that is no label name and cuts a long value to the length it reads', () => {
    for (const by of ['a%22%7D', 'a%20b', '1a', '', 'a'.repeat(101)]) expect(readProfilesAddress(new URLSearchParams(`pby=${by}&pa=x&pb=y`)).splitBy, by).toBe('')
    const written = writeProfilesAddress(new URLSearchParams(''), { ...base, splitBy: 'pod', valueA: 'a'.repeat(300), valueB: 'b' })
    expect(written.get('pa')).toHaveLength(200)
  })
  it('leaves the split out when it is not chosen and keeps the other parameters', () => {
    expect(writeProfilesAddress(new URLSearchParams('from=now-1h&pby=pod&pa=a&pb=b'), base).toString()).toBe('from=now-1h')
    expect(writeProfilesAddress(new URLSearchParams('from=now-1h'), { ...base, splitBy: 'pod' }).toString()).toBe('from=now-1h&pby=pod')
  })
})
