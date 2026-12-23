import { afterEach, describe, expect, it, vi } from 'vitest'

// Whether the Drilldown line sits under a signal screen: not under Traces where the trace store cannot answer TraceQL
// metrics (Jaeger and the like), whose opened line would hold one sentence of "no RED" and no panel.

const state = vi.hoisted(() => ({ backend: 'tempo' }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('../drilldown/Drilldown', async () => {
  const { createElement } = await import('react')
  return { default: ({ screen }: { screen: string }) => createElement('div', { 'data-testid': `drilldown-${screen}` }) }
})
vi.mock('../explore/ExplorePage', async () => {
  const { createElement } = await import('react')
  return { default: ({ drilldown }: { drilldown?: unknown }) => createElement('div', { 'data-testid': 'explore' }, drilldown as never) }
})
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return {
    useObsSources: () => obsSourcesOf({
      cluster: 'c1', can: () => true, prometheus: undefined,
      features: { traceStore: { enabled: true, clusters: ['c1'], backend: state.backend }, logSearch: { enabled: true, clusters: ['c1'], backend: 'loki' } } as never,
    }),
  }
})

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import SignalScreen from './SignalScreen'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})
const draw = async (screen: 'logs' | 'traces') => {
  mounted = await mount(createElement(MemoryRouter, null, createElement(SignalScreen, { screen })))
  await mounted.settle()
  return mounted
}

describe('the Drilldown under a signal screen', () => {
  it('is under Traces for a Tempo store and under Logs', async () => {
    state.backend = 'tempo'
    const t = await draw('traces')
    expect(t.find('explore')).not.toBeNull()
    expect(t.find('drilldown-traces')).not.toBeNull()
    await t.unmount()
    expect((await draw('logs')).find('drilldown-logs')).not.toBeNull()
  })

  it('is not under Traces for a store that answers no TraceQL metrics, where the screen itself stays', async () => {
    state.backend = 'jaeger'
    const t = await draw('traces')
    expect(t.find('explore')).not.toBeNull()
    expect(t.find('drilldown-traces')).toBeNull()
  })
})
