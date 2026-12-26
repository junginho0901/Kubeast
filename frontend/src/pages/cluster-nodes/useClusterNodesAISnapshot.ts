import { useMemo } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import type { NodeInfo, NodeMetric } from './clusterNodeHelpers'

interface Params {
  nodes: NodeInfo[] | undefined
  pagedNodes: NodeInfo[]
  sortedNodesCount: number
  currentPage: number
  rowsPerPage: number
  searchQuery: string
  metricsMap: Map<string, NodeMetric>
  /** the usage read was refused or failed with none held: no high-usage count is known */
  metricsNotRead?: boolean
}

const parsePercent = (v?: string | null): number | null => {
  if (!v) return null
  const m = String(v).match(/(-?\d+(?:\.\d+)?)/)
  return m ? Number(m[1]) : null
}

export function useClusterNodesAISnapshot({
  nodes,
  pagedNodes,
  sortedNodesCount,
  currentPage,
  rowsPerPage,
  searchQuery,
  metricsMap,
  metricsNotRead = false,
}: Params) {
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(nodes)) return null

    const readyCount = nodes.filter((n) => /ready/i.test(n.status) && !/notready/i.test(n.status)).length
    const notReadyCount = nodes.length - readyCount

    const highCpu: string[] = []
    const highMem: string[] = []
    for (const n of nodes) {
      const metric = metricsMap.get(n.name)
      const cpu = parsePercent(metric?.cpu_percent)
      const mem = parsePercent(metric?.memory_percent)
      if (cpu !== null && cpu > 85) highCpu.push(n.name)
      if (mem !== null && mem > 85) highMem.push(n.name)
    }

    const prefix = notReadyCount > 0 || highCpu.length > 0 || highMem.length > 0 ? '⚠️ ' : ''
    const alerts: string[] = []
    if (notReadyCount > 0) alerts.push(`NotReady ${notReadyCount}`)
    if (highCpu.length > 0) alerts.push(`CPU 85%+ ${highCpu.length}`)
    if (highMem.length > 0) alerts.push(`Mem 85%+ ${highMem.length}`)
    const alertStr = alerts.length ? `, ${alerts.join(', ')}` : ''
    const summary = `${prefix}nodes: ${nodes.length} (Ready ${readyCount}${alertStr})`

    const nodesWithMetric = pagedNodes.map((n) => {
      const metric = metricsMap.get(n.name)
      return {
        ...n,
        cpu_percent: metric?.cpu_percent,
        memory_percent: metric?.memory_percent,
      }
    })

    return {
      source: 'base' as const,
      summary,
      data: {
        filters: { search: searchQuery || undefined },
        stats: {
          total: nodes.length,
          ready: readyCount,
          not_ready: notReadyCount,
          // usage that was not read is no count of 0 (the usage layer says why)
          high_cpu_count: metricsNotRead ? undefined : highCpu.length,
          high_memory_count: metricsNotRead ? undefined : highMem.length,
        },
        ...summarizeList(nodesWithMetric as unknown as Record<string, unknown>[], {
          total: sortedNodesCount,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'status', 'roles', 'version', 'age', 'cpu_percent', 'memory_percent', 'internal_ip'],
          filterProblematic: (n) => {
            const node = n as unknown as NodeInfo & { cpu_percent?: string; memory_percent?: string }
            if (!/ready/i.test(node.status) || /notready/i.test(node.status)) return true
            const cpu = parsePercent(node.cpu_percent)
            const mem = parsePercent(node.memory_percent)
            return (cpu !== null && cpu > 85) || (mem !== null && mem > 85)
          },
          // the counts below are those of every node
          interpretsWholeList: true,
          interpret: () => {
            const out: string[] = []
            if (notReadyCount > 0) out.push(`⚠️ ${notReadyCount} nodes not Ready`)
            if (highCpu.length > 0) out.push(`⚠️ ${highCpu.length} nodes over 85% CPU: ${highCpu.slice(0, 5).join(', ')}`)
            if (highMem.length > 0) out.push(`⚠️ ${highMem.length} nodes over 85% memory: ${highMem.slice(0, 5).join(', ')}`)
            return out
          },
          linkBuilder: (n) => {
            const node = n as unknown as NodeInfo
            return buildResourceLink('Node', undefined, node.name)
          },
        }),
      },
    }
  }, [nodes, pagedNodes, sortedNodesCount, currentPage, rowsPerPage, searchQuery, metricsMap, metricsNotRead])

  useAIContext(aiSnapshot, [aiSnapshot])
}
