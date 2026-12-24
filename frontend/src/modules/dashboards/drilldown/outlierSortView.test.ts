import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The "by outlier" button as it draws and what it reads: nothing until pressed, then one TSDB status read and one
// instant query; nothing offered where "Why heavy" is not.

const state = vi.hoisted(() => ({ metrics: { state: 'on', shared: false, namespaceLimited: false }, get: vi.fn(), instant: vi.fn() }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: state.metrics }) }))
vi.mock(import('@/services/api/client'), async (importOriginal) => ({ ...(await importOriginal()), client: { get: state.get } as never }))
vi.mock('../api', () => ({ queryApi: { instant: state.instant } }))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../renderTest'
import OutlierSort from './OutlierSortPanel'

let mounted: Mounted | null = null
const picked: string[] = []
beforeEach(() => {
  state.metrics = { state: 'on', shared: false, namespaceLimited: false }
  picked.length = 0
  state.get.mockReset()
  state.instant.mockReset()
  state.get.mockResolvedValue({ data: { status: { series: 1, label_pairs: 1, series_by_metric: [{ name: 'up', value: 9 }], values_by_label: [], memory_by_label: [] } } })
  state.instant.mockResolvedValue({ available: true, results: ['a', 'b', 'c', 'd', 'e'].map((pod, i) => ({ metric: { kubeast_metric: 'up', pod }, value: i === 4 ? 100 : i })) })
})
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const draw = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(OutlierSort, { cluster: 'c1', atMs: 1000_000, onPick: (m: string) => picked.push(m) })))
  return mounted
}

describe('the outlier button', () => {
  it('reads nothing until pressed, then the status and one query, and picks a metric', async () => {
    const m = await draw()
    await m.settle()
    expect(state.get).not.toHaveBeenCalled()
    await m.click(m.find('drilldown-outliers-ask'))
    await m.settle()
    await m.settle()
    expect(state.get).toHaveBeenCalledTimes(1)
    expect(state.instant).toHaveBeenCalledTimes(1)
    expect(state.instant.mock.calls[0][2]).toBe(1000)
    expect(m.find('drilldown-outliers-basis')).not.toBeNull()
    // the pressed button stays, so the keyboard focus is not dropped
    expect(m.props(m.find('drilldown-outliers-ask'))['aria-disabled']).toBe(true)
    await m.click(m.find('drilldown-outliers-pick'))
    expect(picked).toEqual(['up'])
  })

  it('offers nothing for a shared store', async () => {
    state.metrics = { state: 'on', shared: true, namespaceLimited: false }
    const m = await draw()
    await m.settle()
    expect(m.find('drilldown-outliers-ask')).toBeNull()
  })
})
