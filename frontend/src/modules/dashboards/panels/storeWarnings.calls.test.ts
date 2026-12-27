import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { readAppMap } from '../appMap/appMapRead'
import { readCalls } from './consoleReads'
import { SourceNotes } from './graphNotes'

const said = vi.hoisted(() => 'This store holds several clusters')
vi.mock('@/services/api/client', () => ({
  client: { get: async () => ({ data: { calls: { available: true, sources: [], edges: [], warnings: [said] } } }) },
}))

describe('a metrics store that holds several clusters is said on', () => {
  it('the call graph, from the answer both reads keep', async () => {
    const window = { start: '2026-12-27T00:00:00Z', end: '2026-12-27T01:00:00Z' }
    const calls = await readCalls('c1', 'shop', window)
    expect(calls?.warnings).toEqual([said])
    expect((await readAppMap('c1', 'shop', window)).calls?.warnings).toEqual([said])
    expect(renderToStaticMarkup(createElement(SourceNotes, { calls: calls! }))).toContain(said)
  })
})
