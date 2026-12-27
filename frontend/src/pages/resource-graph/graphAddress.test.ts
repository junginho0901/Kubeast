import { describe, expect, it } from 'vitest'
import { ALL_EDGE_TYPES, DEFAULT_KINDS } from './constants'
import { addressStep, readAddress, writeAddress, type GraphAddress } from './graphAddress'

const base: GraphAddress = { namespaces: null, groupBy: 'none', issues: false, q: '', related: false, kinds: new Set(DEFAULT_KINDS), edges: new Set(ALL_EDGE_TYPES) }

describe('graph address', () => {
  it('writes nothing for the defaults and reads them back', () => {
    expect(writeAddress(new URLSearchParams(), base).toString()).toBe('')
    expect(readAddress(new URLSearchParams())).toEqual(base)
  })

  it('round-trips every key', () => {
    const a: GraphAddress = { namespaces: ['shop', 'kube-system'], groupBy: 'node', issues: true, q: 'api', related: true, kinds: new Set(['Pod', 'Service']), edges: new Set(['owns', 'selects']) }
    const p = writeAddress(new URLSearchParams(), a)
    expect(p.get('namespace')).toBe('shop,kube-system')
    expect(p.get('group')).toBe('node')
    expect(p.get('status')).toBe('issues')
    expect(p.get('related')).toBe('1')
    expect(readAddress(new URLSearchParams(p.toString()))).toEqual(a)
  })

  it('keeps the other keys of the address (the drawer, the flow chips) and replaces the graph keys', () => {
    const prev = new URLSearchParams('detail=Pod/shop/a&flow=port%3A80&flow=ns%3Ax&group=node&q=old')
    const p = writeAddress(prev, { ...base, q: 'new' })
    expect(p.get('detail')).toBe('Pod/shop/a')
    expect(p.getAll('flow')).toEqual(['port:80', 'ns:x'])
    expect(p.has('group')).toBe(false)
    expect(p.get('q')).toBe('new')
  })

  it('reads a value it does not know as the default and drops names it does not know', () => {
    const a = readAddress(new URLSearchParams('group=zone&status=all&related=yes&kinds=Foo,Bar&edges=nope'))
    expect(a).toEqual(base)
    expect(readAddress(new URLSearchParams('kinds=Pod,Foo')).kinds).toEqual(new Set(['Pod']))
  })

  it('keeps a deliberate empty choice apart from an absent one', () => {
    expect(readAddress(new URLSearchParams('namespace=')).namespaces).toEqual([])
    expect(writeAddress(new URLSearchParams(), { ...base, namespaces: [] }).has('namespace')).toBe(true)
    expect(readAddress(new URLSearchParams('kinds=')).kinds.size).toBe(0)
    expect(writeAddress(new URLSearchParams(), { ...base, kinds: new Set() }).get('kinds')).toBe('')
  })

  it('does not write or read more than 30 namespaces, and cuts a query at 100 characters', () => {
    const many = Array.from({ length: 31 }, (_, i) => `ns${i}`)
    expect(writeAddress(new URLSearchParams(), { ...base, namespaces: many }).has('namespace')).toBe(false)
    expect(readAddress(new URLSearchParams(`namespace=${many.join(',')}`)).namespaces).toBeNull()
    const thirty = many.slice(0, 30)
    expect(readAddress(writeAddress(new URLSearchParams(), { ...base, namespaces: thirty })).namespaces).toEqual(thirty)
    expect(readAddress(new URLSearchParams(`q=${'a'.repeat(150)}`)).q).toHaveLength(100)
    expect(writeAddress(new URLSearchParams(), { ...base, q: 'a'.repeat(150) }).get('q')).toHaveLength(100)
  })

  it('leaves the default namespace out and still reads the old ?namespace= links', () => {
    expect(writeAddress(new URLSearchParams(), { ...base, namespaces: ['default'] }).has('namespace')).toBe(false)
    expect(readAddress(new URLSearchParams('namespace=a,b')).namespaces).toEqual(['a', 'b'])
  })

  it('writes only its own keys: not the traffic view, not the expanded groups', () => {
    const a: GraphAddress = { namespaces: ['a'], groupBy: 'node', issues: true, q: 'x', related: true, kinds: new Set(['Pod']), edges: new Set(['owns']) }
    expect([...writeAddress(new URLSearchParams(), a).keys()].sort()).toEqual(['edges', 'group', 'kinds', 'namespace', 'q', 'related', 'status'])
  })
})

describe('addressStep', () => {
  it('takes in the link that was open at the start again after the person changed the search', () => {
    // the person clears the search: the page writes an empty address and sees it come back
    const back = addressStep([''], 'q=web', '')
    expect(back.adopt).toBe(false)
    // the same link pressed again is another address than the one the page stands for
    expect(addressStep(back.own, back.adopted, 'q=web').adopt).toBe(true)
  })
  it('lets an address the page wrote itself by, and an unchanged one', () => {
    
    expect(addressStep(['a', 'b'], 'x', 'b')).toEqual({ own: [], adopted: 'b', adopt: false })
    expect(addressStep([], 'x', 'x').adopt).toBe(false)
  })
  it('does not read the address again when only the drawer opened or closed, so a choice it cannot hold stays', () => {
    // 31 namespaces chosen: the address holds none, and a press on a box adds only `detail`
    expect(addressStep([], '', 'detail=Deployment%2Fshop%2Fweb').adopt).toBe(false)
    expect(addressStep([], 'q=web&detail=Pod%2Fa%2Fb', 'q=web').adopt).toBe(false)
    expect(addressStep([], 'q=web', 'q=db&detail=Pod%2Fa%2Fb').adopt).toBe(true)
  })
})

describe('more namespaces than the address holds', () => {
  const many = Array.from({ length: 31 }, (_, i) => `ns${i}`)
  it('keeps how many were chosen, so the link does not open `default` without saying it', () => {
    const p = writeAddress(new URLSearchParams(), { ...base, namespaces: many })
    expect(p.has('namespace')).toBe(false)
    expect(readAddress(p).namespacesNotKept).toBe(31)
  })
  it('says the same of a link that names them all', () => {
    expect(readAddress(new URLSearchParams(`namespace=${many.join(',')}`)).namespacesNotKept).toBe(31)
  })
  it('says nothing for a link that holds its namespaces', () => {
    expect(readAddress(new URLSearchParams('namespace=a,b&namespaces_over=99')).namespacesNotKept).toBeUndefined()
    expect(readAddress(new URLSearchParams('namespaces_over=3')).namespacesNotKept).toBeUndefined()
    expect(writeAddress(new URLSearchParams('namespaces_over=31'), { ...base, namespaces: ['a'] }).has('namespaces_over')).toBe(false)
  })
})

describe('an address written back as it was read', () => {
  it('keeps how many namespaces were not kept, until some are chosen', () => {
    const p = new URLSearchParams('namespaces_over=31')
    const read = readAddress(p)
    expect(writeAddress(p, read).get('namespaces_over')).toBe('31')
    expect(writeAddress(p, { ...read, namespaces: ['a'], namespacesNotKept: undefined }).has('namespaces_over')).toBe(false)
  })
})

describe('a link written before the TLS lines', () => {
  it('draws them, and is left as it was', () => {
    const p = new URLSearchParams('edges=owns,selects')
    expect(readAddress(p).edges).toEqual(new Set(['owns', 'selects', 'tls']))
    expect(writeAddress(p, readAddress(p)).toString()).toBe('edges=owns%2Cselects')
  })
  it('is told apart from a choice that turns them off', () => {
    const off = writeAddress(new URLSearchParams(), { ...base, edges: new Set(['owns', 'selects']) })
    expect(off.get('edges')).toBe('owns,selects,-tls')
    expect(readAddress(off).edges).toEqual(new Set(['owns', 'selects']))
    expect(readAddress(new URLSearchParams('edges=')).edges.size).toBe(0)
    expect(readAddress(new URLSearchParams('edges=nope')).edges).toEqual(new Set(ALL_EDGE_TYPES))
  })
})
