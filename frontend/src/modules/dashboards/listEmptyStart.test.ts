import { describe, expect, it } from 'vitest'

import { DRAFT_PERMISSION } from './ai/draft/draft'
import { startLinks } from './listEmptyStart'

const WRITE = 'resource.dashboard.write'
const offer = (matrix: Record<string, string[]>, over: Record<string, unknown> = {}) => ({
  ai: 'on' as const, modulesOn: ['dashboards'], matrix, me: { permissions_matrix: matrix }, cluster: 'c1', ...over,
})
const both = { c1: [DRAFT_PERMISSION, WRITE] }
const keys = (o: ReturnType<typeof offer>, mayWrite = true, filtered = false) => startLinks({ mayWrite, filtered, offer: o }).map((l) => l.key)

describe('the start links of an empty dashboards list', () => {
  it('are three, to Templates, AI and the import, for a person who may write', () => {
    const links = startLinks({ mayWrite: true, filtered: false, offer: offer(both) })
    expect(links.map((l) => [l.key, l.to])).toEqual([['templates', '/dashboards?tab=templates'], ['ai', '/dashboards/new'], ['import', '/dashboards/import']])
    expect(links[1].state).toEqual({ ai: true })
  })

  it.each([
    ['AI permission on c1 but write only on c2', offer({ c1: [DRAFT_PERMISSION], c2: [WRITE] })],
    ['write limited to namespaces', offer(both, { me: { permissions_matrix: both, cluster_namespaces: { c1: ['prod'] } } })],
    ['AI off', offer(both, { ai: 'off' })],
    ['the module off', offer(both, { modulesOn: [] })],
  ])('leave the AI one out with %s, as the editor draws no AI box', (_n, o) => {
    expect(keys(o)).toEqual(['templates', 'import'])
  })

  it('are none for a read-only person', () => {
    expect(keys(offer(both), false)).toEqual([])
  })

  it('are none while a search or a filter narrows the list', () => {
    expect(keys(offer(both), true, true)).toEqual([])
  })
})
