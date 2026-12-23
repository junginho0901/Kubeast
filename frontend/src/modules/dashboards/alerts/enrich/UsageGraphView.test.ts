import { afterEach, describe, expect, it, vi } from 'vitest'

// The alert's start on the usage graph: a line where it falls in the samples, words only when it is outside them.

const answer = vi.hoisted(() => ({ data: { available: true, results: [{ points: [100, 200, 300, 400, 500].map((t) => ({ t: t * 1, v: 1 })) }] } as unknown }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../strings', () => ({}))
vi.mock('@tanstack/react-query', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useQuery: () => ({ data: answer.data, isError: false }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))

import { createElement } from 'react'

import { mount, type Mounted } from '../../renderTest'
import { UsageGraphButton } from './UsageGraphView'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const draw = async (startsAt: string) => {
  mounted = await mount(createElement(UsageGraphButton, { row: { resource: 'memory', request: null, limit: null } as never, target: { startsAt } as never }))
  await mounted.click(mounted.find('enrich-usage-graph-button'))
  return mounted
}

describe('the alert start on the usage graph', () => {
  it('draws the line and its words where the alert started inside the samples', async () => {
    const m = await draw(new Date(200_000).toISOString())
    expect(m.find('enrich-usage-graph-start')?.attributes.x1).toBe('25')
    expect(m.find('enrich-usage-graph-start-label')?.textContent).toBe('dashboards.alertEnrich.usageGraphStart')
  })

  it('says it was before the samples and draws no line', async () => {
    const m = await draw(new Date(10_000).toISOString())
    expect(m.find('enrich-usage-graph-start')).toBeNull()
    expect(m.find('enrich-usage-graph-start-label')?.textContent).toBe('dashboards.alertEnrich.usageGraphStartBefore')
  })
})
