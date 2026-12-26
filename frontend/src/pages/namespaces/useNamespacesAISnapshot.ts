import { useMemo } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import type { NamespaceInfo } from './namespaceHelpers'

interface Params {
  namespaces: NamespaceInfo[] | undefined
  pagedNamespaces: NamespaceInfo[]
  sortedNamespacesCount: number
  currentPage: number
  rowsPerPage: number
  searchQuery: string
}

export function useNamespacesAISnapshot({
  namespaces,
  pagedNamespaces,
  sortedNamespacesCount,
  currentPage,
  rowsPerPage,
  searchQuery,
}: Params) {
  const aiSnapshot = useMemo(() => {
    // a list read empty is 0 namespaces; only one not read (loading, refused, failed) registers nothing
    if (!Array.isArray(namespaces)) return null
    const total = namespaces.length
    // a namespace of a grant the cluster gave nothing for: not known to be there, active or not
    const unreadable = namespaces.filter((n) => n.status === 'Unreadable').length
    const inactive = namespaces.filter((n) => !/active/i.test(n.status)).length - unreadable
    const prefix = inactive + unreadable > 0 ? '⚠️ ' : ''
    const notes = [inactive ? `Inactive ${inactive}` : '', unreadable ? `Unreadable ${unreadable}` : ''].filter(Boolean)
    return {
      source: 'base' as const,
      summary: `${prefix}Namespace: ${total}${notes.length ? ` (${notes.join(', ')})` : ''}`,
      data: {
        filters: { search: searchQuery || undefined },
        stats: { total, inactive, ...(unreadable ? { unreadable } : {}) },
        ...summarizeList(pagedNamespaces as unknown as Record<string, unknown>[], {
          total: sortedNamespacesCount,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'status', 'age'],
          filterProblematic: (n) => !/active/i.test((n as unknown as NamespaceInfo).status),
          linkBuilder: (n) => {
            const ns = n as unknown as NamespaceInfo
            return buildResourceLink('Namespace', undefined, ns.name)
          },
        }),
      },
    }
  }, [namespaces, pagedNamespaces, sortedNamespacesCount, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])
}
