import { describe, expect, it } from 'vitest'

import { INSPECT_EVENT, inspectFor, inspectPanel, listenInspect } from './viewWiring'

describe('the "p i" event', () => {
  it('names the box it is for, and only that box answers', () => {
    const seen: string[] = []
    const target = new EventTarget()
    target.addEventListener(INSPECT_EVENT, (e) => {
      for (const name of ['cpu', 'cpu#a', 'mem']) if (inspectFor(e, name)) seen.push(name)
    })
    inspectPanel(target, 'cpu#a')
    inspectPanel(target, 'mem')
    inspectPanel(target, 'other')
    expect(seen).toEqual(['cpu#a', 'mem'])
  })

  it('toggles a panel only for its own box name, and no more once it is removed', () => {
    const target = new EventTarget()
    const toggled: string[] = []
    const off = ['cpu', 'mem'].map((n) => listenInspect(target, n, () => toggled.push(n)))
    inspectPanel(target, 'cpu')
    inspectPanel(target, 'other')
    expect(toggled).toEqual(['cpu'])
    off[0]()
    inspectPanel(target, 'cpu')
    inspectPanel(target, 'mem')
    expect(toggled).toEqual(['cpu', 'mem'])
  })
})
