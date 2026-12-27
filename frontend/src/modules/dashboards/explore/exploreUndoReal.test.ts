import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('react-i18next', async (actual) => ({ ...(await actual<Record<string, unknown>>()), useTranslation: () => ({ t: (k: string) => k }) }))
const post = vi.hoisted(() => vi.fn())
const get = vi.hoisted(() => vi.fn(async () => ({ data: [{ name: 'web' }] })))
vi.mock('@/services/api/client', async (actual) => ({ ...(await actual<Record<string, unknown>>()), client: { post, get } }))
import { createElement, createRef, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '../renderTest'
import ExploreAssist, { type ExploreAssistHandle } from './ExploreAssist'
import type { ObsSources } from '@/utils/obsSources'

const obs = { write: 'on', metrics: { state: 'on', shared: false }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'ns' } }, traces: { state: 'off', readable: true } } as unknown as ObsSources
const source = { metricNames: async () => ({ names: ['up'], truncated: false }), attributeNames: async () => ['app'] }
const reply = (expr: string, more = {}) => ({ data: { say: 'I set it.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr } }], ask: [], dropped: [], tries: 1, ...more } })
let box = ''
const ref = createRef<ExploreAssistHandle>()
function Page({ first }: { first: string }) {
  const [draft, setDraft] = useState(first)
  box = draft
  return createElement(ExploreAssist, { aiOn: true, mayWrite: true, cluster: 'c1', store: 'prometheus', kind: 'timeseries', draft, onDraft: setDraft, error: '', range: { from: 'now-1h', to: 'now' }, obs, source, ref } as never)
}
let m: Mounted | null = null
afterEach(async () => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); await m?.unmount(); m = null; post.mockReset() })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const later = (v: unknown) => new Promise((r) => { setTimeout(() => r(v), 40) })

async function twice(act: boolean) {
  m = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Page, { first: 'Q0' })))
  if (!act) vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  const go = async () => { if (act) await m!.settle(); else await wait(700) }
  post.mockImplementation(() => later(reply('up{job="one"}')))
  ref.current!.write('first')
  await go(); await go(); await go()
  post.mockImplementation(() => later(reply('up{job="two"}')))
  ref.current!.write('second')
  await go(); await go(); await go()
  const undo = m!.find('explore-ai-undo')
  const onClick = m!.props(undo).onClick as () => void
  onClick()
  await go()
  return { afterUndo: box }
}
describe('Undo after AI answers, with React scheduling as in a browser', () => {
  it('gives back the first query after two answers in a row', async () => {
    const r = await twice(false)
    expect(r.afterUndo).toBe('Q0')
  }, 60_000)
  it('gives back the first query after a kept namespace name is swapped', async () => {
    m = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Page, { first: 'Q0' })))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    post.mockImplementation(() => later(reply('up{namespace="gone"}', { namespace_kept: [{ ref_id: 'A', names: ['gone'], named: [], unseen: false, choices: [{ name: 'web', expr: 'up{namespace="web"}' }] }] })))
    ref.current!.write('first')
    await wait(2000)
    ;(m.props(m.find('ai-namespace-swap')).onClick as () => void)()
    await wait(500)
    ;(m.props(m.find('explore-ai-undo')).onClick as () => void)()
    await wait(500)
    expect(box).toBe('Q0')
  }, 60_000)
  it('gives back the first query after two answers, each step inside act', async () => {
    const r = await twice(true)
    expect(r.afterUndo).toBe('Q0')
  }, 60_000)
})
