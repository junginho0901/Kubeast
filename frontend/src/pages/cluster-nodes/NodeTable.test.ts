import { createElement, createRef } from 'react'
import { expect, it } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import NodeTable from './NodeTable'
import type { NodeInfo, NodeMetric } from './clusterNodeHelpers'

it('shows "-" for a percentage the server did not send', () => {
  const node = { name: 'n1', status: 'Ready', roles: [] } as unknown as NodeInfo
  const metric = { name: 'n1', cpu: '100m', memory: '1Gi' } as unknown as NodeMetric
  const html = renderToStaticMarkup(createElement(NodeTable, {
    pagedNodes: [node], sortedNodesCount: 1, metricsMap: new Map([['n1', metric]]), isLoadingNodes: false,
    sortKey: null, sortDir: 'asc', onSort: () => {}, currentPage: 1, totalPages: 1, rowsPerPage: 10, onPageChange: () => {},
    tableContainerRef: createRef<HTMLDivElement>(), tableBodyRef: createRef<HTMLDivElement>(),
    theadRef: createRef<HTMLTableSectionElement>(), firstRowRef: createRef<HTMLTableRowElement>(),
    onRowClick: () => {}, tr: (_key: string, fallback: string) => fallback,
  }))
  expect(html).toContain('100m (-)')
  expect(html).toContain('1Gi (-)')
  expect(html).not.toContain('undefined')
})
