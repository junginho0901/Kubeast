import { afterEach, describe, expect, it, vi } from 'vitest'

// The trace drawer takes the cluster to read from the address (?traceCluster=) when it is not the cluster chosen in the
// console: an exemplar of a dashboard that reads another cluster opens its trace there, as the person (what the person may
// not read on that cluster is that cluster's refusal), and the span links, which lead to the screens of the console's own
// cluster, are not drawn for it.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: object) => (o ? `${key}:${JSON.stringify(o)}` : key) }) }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (props: { subtitle?: unknown; children?: unknown }) => [props.subtitle, props.children] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('../strings', () => ({}))
vi.mock('./TraceWaterfall', () => ({
  default: (props: { cluster: string; renderSpanActions?: unknown }) => `waterfall:${props.cluster}:${props.renderSpanActions ? 'links' : 'no-links'}`,
}))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../renderTest'
import { ClusterContext } from '@/contexts/ClusterContext'
import { traceKey } from '../queries'
import TraceDrawer from './TraceDrawer'
import { traceClusterOf, traceIdOf, withTrace, withoutTrace } from './traceParam'
import type { TraceAnswer } from './traceModel'

const ID = 'ab12cd'
const trace: TraceAnswer = { traceId: ID, total: 1, hidden: 0, errors: 0, truncated: false, spans: [{ spanId: 'a', name: 'GET /orders', service: 'checkout', start: '2026-01-01T00:00:00Z', durationMs: 5 }] }

describe('the address of a trace and its cluster', () => {
  it('names the cluster only when one is given, and takes both out together', () => {
    expect(withTrace('?var-ns=web', ID)).toBe(`?var-ns=web&trace=${ID}`)
    expect(withTrace('?var-ns=web', ID, 'c2')).toBe(`?var-ns=web&trace=${ID}&traceCluster=c2`)
    expect(withTrace(`?trace=old&traceCluster=c9`, ID)).toBe(`?trace=${ID}`)
    expect(traceClusterOf(`?trace=${ID}&traceCluster=c2`)).toBe('c2')
    expect(traceClusterOf(`?trace=${ID}`)).toBeNull()
    expect(traceIdOf(`?trace=${ID}&traceCluster=c2`)).toBe(ID)
    expect(withoutTrace(`?var-ns=web&trace=${ID}&traceCluster=c2`)).toBe('?var-ns=web')
    expect(withoutTrace(`?trace=${ID}&traceCluster=c2`)).toBe('')
  })
})

let mounted: Mounted | undefined
afterEach(async () => {
  await mounted?.unmount()
  mounted = undefined
})

async function open(search: string, selected: string): Promise<string> {
  const client = new QueryClient()
  for (const c of ['c1', 'c2']) client.setQueryData(traceKey(c, ID, undefined, undefined), trace)
  mounted = await mount(
    createElement(QueryClientProvider, { client },
      createElement(ClusterContext.Provider, { value: { currentCluster: selected } as never },
        createElement(MemoryRouter, { initialEntries: [`/dashboards/d-1${search}`] }, createElement(TraceDrawer)))),
  )
  await mounted.settle()
  return mounted.text()
}

describe('the trace drawer', () => {
  it('reads the cluster the address names and draws no span links for it', async () => {
    const text = await open(`?trace=${ID}&traceCluster=c2`, 'c1')
    expect(text).toContain('"cluster":"c2"')
    expect(text).toContain('waterfall:c2:no-links')
  })

  it('reads the cluster chosen in the console when the address names none, with the span links', async () => {
    const text = await open(`?trace=${ID}`, 'c1')
    expect(text).toContain('"cluster":"c1"')
    expect(text).toContain('waterfall:c1:links')
  })
})
