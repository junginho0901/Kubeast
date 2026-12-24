import { describe, expect, it } from 'vitest'
import { relatedOf } from './related'

const b = (id: string, kind: string) => ({ id, kind })
const l = (source: string, target: string) => ({ source, target })

describe('related boxes', () => {
  const boxes = [b('dep', 'Deployment'), b('rs', 'ReplicaSet'), b('pod', 'Pod'), b('svc', 'Service'), b('sa', 'ServiceAccount'), b('other', 'Deployment'), b('otherPod', 'Pod')]
  const lines = [l('dep', 'rs'), l('rs', 'pod'), l('svc', 'pod'), l('sa', 'pod'), l('sa', 'otherPod'), l('other', 'otherPod')]

  it('follows the lines both ways from what matched', () => {
    expect([...relatedOf(boxes, lines, new Set(['pod']))].sort()).toEqual(['dep', 'pod', 'rs', 'sa', 'svc'])
  })

  it('draws a shared kind but does not go on through it', () => {
    const keep = relatedOf(boxes, lines, new Set(['pod']))
    expect(keep.has('sa')).toBe(true)
    expect(keep.has('otherPod')).toBe(false)
    expect(keep.has('other')).toBe(false)
  })

  it('brings in only the neighbours of a matched box of a shared kind', () => {
    expect([...relatedOf(boxes, lines, new Set(['sa']))].sort()).toEqual(['otherPod', 'pod', 'sa'])
  })

  it('walks a loop once', () => {
    const ring = [b('a', 'Pod'), b('b', 'Pod'), b('c', 'Pod')]
    expect(relatedOf(ring, [l('a', 'b'), l('b', 'c'), l('c', 'a')], new Set(['a'])).size).toBe(3)
  })

  it('does not walk a line type or a kind that was switched off (they are not in the lists it is given)', () => {
    const withoutRs = boxes.filter((x) => x.id !== 'rs')
    expect([...relatedOf(withoutRs, lines, new Set(['pod']))].sort()).toEqual(['pod', 'sa', 'svc'])
    expect([...relatedOf(boxes, lines.filter((x) => x.source !== 'svc'), new Set(['pod']))].includes('svc')).toBe(false)
  })

  it('keeps a box reached from a shared seed walkable when another match reaches it by a line', () => {
    const keep = relatedOf(boxes, lines, new Set(['sa', 'dep']))
    expect(keep.has('pod')).toBe(true)
    expect(keep.has('rs')).toBe(true)
  })

  it('is empty for nothing matched', () => {
    expect(relatedOf(boxes, lines, new Set()).size).toBe(0)
  })
})
