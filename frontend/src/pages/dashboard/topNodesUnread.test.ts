import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import '@/i18n'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { DashboardTopResources } from './DashboardTopResources'

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))

describe('top nodes without a share of the node', () => {
  it('show a dash where the percentage is not there', () => {
    const topResources = { top_pods: [], top_nodes: [{ name: 'n1', cpu: '250m', memory: '512Mi' }] }
    const html = renderToStaticMarkup(createElement(DashboardTopResources, { topResources: topResources as never, isLoading: false, isError: false, metricsUnavailable: false }))
    expect(html.match(/tabular-nums[^"]*">-</g)).toHaveLength(2)
  })
})
