// Resource graph 페이지 상단 헤더 (namespace 멀티선택 / 검색 / Group By / Status / 필터 패널)
//
// frontend/src/pages/ResourceGraph.tsx 의 헤더 JSX (namespace 드롭다운 + 검색 +
// Group By + Issues + Filter toggle + Filter panel) 추출. dropdown click-outside
// useEffect 도 자체 보유.

import { Dispatch, ReactNode, SetStateAction, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Filter, Search, X, Check } from 'lucide-react'
import type { ResourceGraphEdgeType } from '@/services/api'
import {
  ALL_EDGE_TYPES,
  ALL_KINDS,
  edgeLabel,
  edgeStroke,
  edgeStyles,
  kindIcon,
  SOURCE_GROUPS,
  type GroupBy,
} from './constants'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import { useDismiss } from '@/hooks/useDismiss'

interface NamespaceLite {
  name: string
}

interface Props {
  // counts: the boxes and lines drawn (the filters' result) of the graph's (graphTotals)
  shown: { nodes: number; edges: number }
  totals: { nodes: number; edges: number }
  trafficLineCount?: number
  // namespaces
  namespaces: NamespaceLite[] | undefined
  selectedNamespaces: Set<string>
  setSelectedNamespaces: Dispatch<SetStateAction<Set<string>>>
  isNsDropdownOpen: boolean
  setIsNsDropdownOpen: Dispatch<SetStateAction<boolean>>
  // search
  searchQuery: string
  setSearchQuery: Dispatch<SetStateAction<string>>
  // group by
  groupBy: GroupBy
  setGroupBy: Dispatch<SetStateAction<GroupBy>>
  // status filter
  statusFilter: 'all' | 'issues'
  setStatusFilter: Dispatch<SetStateAction<'all' | 'issues'>>
  // filter panel
  showFilters: boolean
  setShowFilters: Dispatch<SetStateAction<boolean>>
  kindFilters: Set<string>
  setKindFilters: Dispatch<SetStateAction<Set<string>>>
  edgeTypeFilters: Set<string>
  setEdgeTypeFilters: Dispatch<SetStateAction<Set<string>>>
  // controls after the grouping (the traffic switch)
  extra?: ReactNode
  // the pods the graph holds (a group counts its members) and the pod grouping: grouped, some groups expanded, all
  podCounts?: { pods: number; groups: number; apart: number }
  groupPods?: 'grouped' | 'some' | 'all'
  setGroupPods?: (on: boolean) => void
  // groups opened one by one: a button folds them again
  expandedGroups?: number
  collapseGroups?: () => void
  // Show related: the boxes joined to what Issues or the search found, and what was found and drawn
  related?: boolean
  setRelated?: (on: boolean) => void
  relatedCounts?: { matched: number; shown: number }
  // boxes dragged off their place stay so for this graph; the button puts them back
  canResetLayout?: boolean
  resetLayout?: () => void
  timingsOpen?: boolean
  toggleTimings?: () => void
}

export function ResourceGraphHeader({
  shown,
  totals,
  trafficLineCount,
  namespaces,
  selectedNamespaces,
  setSelectedNamespaces,
  isNsDropdownOpen,
  setIsNsDropdownOpen,
  searchQuery,
  setSearchQuery,
  groupBy,
  setGroupBy,
  statusFilter,
  setStatusFilter,
  showFilters,
  setShowFilters,
  kindFilters,
  setKindFilters,
  edgeTypeFilters,
  setEdgeTypeFilters,
  extra,
  podCounts,
  groupPods,
  setGroupPods,
  expandedGroups = 0,
  collapseGroups,
  related = false,
  setRelated,
  relatedCounts,
  canResetLayout,
  resetLayout,
  timingsOpen,
  toggleTimings,
}: Props) {
  const { t } = useTranslation()
  const colorMode = baseColorMode(useColorMode())
  const nsDropdownRef = useRef<HTMLDivElement>(null)

  // Close the dropdown on a press outside or Escape
  useDismiss(isNsDropdownOpen, nsDropdownRef, setIsNsDropdownOpen)

  const toggleNs = (ns: string) => {
    setSelectedNamespaces(prev => {
      const next = new Set(prev)
      if (next.has(ns)) next.delete(ns)
      else next.add(ns)
      return next
    })
  }

  const toggleSourceGroup = (groupId: string) => {
    const group = SOURCE_GROUPS.find(g => g.id === groupId)
    if (!group) return
    setKindFilters(prev => {
      const next = new Set(prev)
      const allEnabled = group.kinds.every(k => next.has(k))
      if (allEnabled) {
        group.kinds.forEach(k => next.delete(k))
      } else {
        group.kinds.forEach(k => next.add(k))
      }
      return next
    })
  }

  const toggleEdgeType = (type: ResourceGraphEdgeType | string) => {
    setEdgeTypeFilters(prev => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }

  return (
    <div className="shrink-0 px-5 py-4 rounded-xl border border-hairline bg-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h1 className="text-3xl font-semibold text-ink">
          {t('resourceGraph.title', 'Resource Graph')}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
          <span data-testid="graph-node-count" data-shown={shown.nodes} data-total={totals.nodes}>
            {shown.nodes < totals.nodes
              ? t('resourceGraph.nodeCountOf', { defaultValue: '{{shown}} of {{n}} nodes', shown: shown.nodes, n: totals.nodes })
              : t('resourceGraph.nodeCount', { defaultValue: '{{n}} nodes', n: totals.nodes })}
          </span>
          <span>·</span>
          <span data-testid="graph-edge-count" data-shown={shown.edges} data-total={totals.edges}>
            {shown.edges < totals.edges
              ? t('resourceGraph.edgeCountOf', { defaultValue: '{{shown}} of {{n}} edges', shown: shown.edges, n: totals.edges })
              : t('resourceGraph.edgeCount', { defaultValue: '{{n}} edges', n: totals.edges })}
          </span>
          {podCounts && podCounts.pods > 0 && (
            <>
              <span>·</span>
              <span data-testid="graph-pod-count" data-pods={podCounts.pods} data-groups={podCounts.groups} data-apart={podCounts.apart}>
                {podCounts.groups > 0
                  ? t('resourceGraph.group.count', { defaultValue: '{{pods}} pods ({{groups}} groups · {{apart}} apart)', pods: podCounts.pods.toLocaleString(), groups: podCounts.groups, apart: podCounts.apart })
                  : t('resourceGraph.group.countPlain', { defaultValue: '{{pods}} pods', pods: podCounts.pods.toLocaleString() })}
              </span>
            </>
          )}
          {trafficLineCount !== undefined && (
            <>
              <span>·</span>
              <span data-testid="traffic-line-count">{t('resourceGraph.traffic.lineCount', { defaultValue: '{{n}} traffic lines', n: trafficLineCount, count: trafficLineCount })}</span>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        {/* Namespace selector (multi-select) */}
        <div className="relative" ref={nsDropdownRef}>
          {/* a fixed width: many namespaces chosen read as the first and a count, so the controls after it stay put */}
          <button
            type="button"
            onClick={() => setIsNsDropdownOpen(!isNsDropdownOpen)}
            aria-expanded={isNsDropdownOpen}
            title={[...selectedNamespaces].join(', ') || undefined}
            data-testid="resource-graph-namespaces"
            className="field w-[220px] flex items-center gap-2 justify-between"
          >
            <span className="truncate min-w-0">
              {selectedNamespaces.size === 0
                ? t('resourceGraph.selectNamespace', 'Select Namespace...')
                : selectedNamespaces.size === 1
                  ? [...selectedNamespaces][0]
                  : t('resourceGraph.namespacesChosen', { defaultValue: '{{first}} +{{more}}', first: [...selectedNamespaces][0], more: selectedNamespaces.size - 1 })}
            </span>
            <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${isNsDropdownOpen ? 'rotate-180' : ''}`} />
          </button>
          {isNsDropdownOpen && (
            <div className="menu absolute top-full left-0 mt-1 min-w-full w-max max-w-[min(360px,90vw)] z-100 max-h-[280px] overflow-y-auto">
              {selectedNamespaces.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedNamespaces(new Set())}
                  className="menu-item text-xs text-slate-400 border-b border-hairline"
                >
                  {t('resourceGraph.clearSelection', 'Clear selection')}
                </button>
              )}
              {(namespaces || []).map(ns => (
                <button
                  key={ns.name}
                  type="button"
                  onClick={() => toggleNs(ns.name)}
                  className="menu-item break-all"
                >
                  <span className={selectedNamespaces.has(ns.name) ? 'font-bold' : 'font-normal'}>{ns.name}</span>
                  {selectedNamespaces.has(ns.name) && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-primary-400" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Search */}
        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder={t('resourceGraph.search', 'Search resources...')}
            value={searchQuery}
            maxLength={100}
            onChange={e => setSearchQuery(e.target.value)}
            className="field w-full pl-8 pr-8"
          />
          {searchQuery && (
            <button onClick={() => setSearchQuery('')} className="btn-icon absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7" aria-label={t('common.clearSearch', 'Clear the search')}>
              <X className="w-3.5 h-3.5 text-slate-400 hover:text-ink" />
            </button>
          )}
        </div>

        {/* Group By */}
        <div className="seg">
          {([['none', 'No grouping'], ['namespace', 'Namespace'], ['node', 'Node'], ['instance', 'Instance']] as const).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setGroupBy(val)}
              data-on={groupBy === val}
            >
              {t(`resourceGraph.groupBy.${val}`, label)}
            </button>
          ))}
        </div>

        {/* Pod grouping: groups of a large owner's pods, or every pod a box */}
        {groupPods && setGroupPods && (
          <div className="seg" data-testid="pod-grouping">
            {([[true, 'grouped', 'Group pods'], [false, 'all', 'Expand all']] as const).map(([on, state, label]) => (
              <button
                key={state}
                type="button"
                onClick={() => setGroupPods(on)}
                aria-pressed={groupPods === state}
              >
                {t(on ? 'resourceGraph.group.groupPods' : 'resourceGraph.group.expandAll', label)}
              </button>
            ))}
            {expandedGroups > 0 && collapseGroups && (
              <button
                type="button"
                onClick={collapseGroups}
                
                data-testid="collapse-groups"
              >
                {t('resourceGraph.collapseGroups', { defaultValue: 'Collapse groups ({{n}})', n: expandedGroups })}
              </button>
            )}
          </div>
        )}

        {extra}

        {/* Status filter */}
        <button
          type="button"
          onClick={() => setStatusFilter(prev => prev === 'all' ? 'issues' : 'all')}
          data-on={statusFilter === 'issues'}
          className="chip h-9"
        >
          ⚠ {t('resourceGraph.issuesOnly', 'Issues')}
        </button>

        {/* Show related: with Issues or a search on, the boxes joined to what it found stay drawn */}
        {setRelated && (
          <>
            <button
              type="button"
              onClick={() => setRelated(!related)}
              disabled={statusFilter !== 'issues' && !searchQuery}
              aria-pressed={related}
              data-testid="show-related"
              className="chip h-9"
            >
              {t('resourceGraph.related', 'Show related')}
            </button>
            {relatedCounts && (
              <span className="text-xs text-slate-400 tabular-nums" data-testid="related-count">
                {t('resourceGraph.relatedCount', { defaultValue: '{{matched}} matched, {{shown}} with related', matched: relatedCounts.matched, shown: relatedCounts.shown })}
              </span>
            )}
          </>
        )}

        {/* Filter toggle */}
        <button
          type="button"
          onClick={() => setShowFilters(!showFilters)}
          aria-expanded={showFilters}
          data-on={showFilters}
          className="chip h-9"
        >
          <Filter className="w-4 h-4" />
          {t('resourceGraph.filter', 'Filter')}
        </button>

        {canResetLayout && resetLayout && (
          <button type="button" onClick={resetLayout} className="chip h-9" data-testid="reset-layout">
            {t('resourceGraph.resetLayout', 'Reset layout')}
          </button>
        )}
        {toggleTimings && (
          <button type="button" onClick={toggleTimings} aria-pressed={!!timingsOpen} className="chip h-9" data-testid="timings-button">
            {t('resourceGraph.timings.title', 'Performance')}
          </button>
        )}
      </div>

      {/* Filter panel */}
      {showFilters && (
        <div className="mt-3 pt-3 border-t border-hairline grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Source groups */}
          <div>
            <div className="text-xs font-medium text-slate-400 mb-2">{t('resourceGraph.sources', 'Sources')}</div>
            <div className="flex flex-wrap gap-1.5">
              {SOURCE_GROUPS.map(group => {
                const allEnabled = group.kinds.every(k => kindFilters.has(k))
                const someEnabled = group.kinds.some(k => kindFilters.has(k))
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => toggleSourceGroup(group.id)}
                    data-on={allEnabled}
                    data-some={someEnabled && !allEnabled}
                    className="chip chip-small"
                  >
                    {group.label}
                  </button>
                )
              })}
            </div>
            <div className="flex flex-wrap gap-1 mt-2">
              {ALL_KINDS.map(kind => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => {
                    setKindFilters(prev => {
                      const next = new Set(prev)
                      if (next.has(kind)) next.delete(kind)
                      else next.add(kind)
                      return next
                    })
                  }}
                  data-on={kindFilters.has(kind)}
                  className="chip chip-small"
                >
                  {kindIcon[kind] || '📄'} {kind}
                </button>
              ))}
            </div>
          </div>

          {/* Edge types */}
          <div>
            <div className="text-xs font-medium text-slate-400 mb-2">{t('resourceGraph.legend', 'Edge types')}</div>
            <div className="flex flex-wrap gap-1.5">
              {ALL_EDGE_TYPES.map(type => {
                const style = edgeStyles[type]
                const stroke = edgeStroke(type, colorMode)
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => toggleEdgeType(type)}
                    data-on={edgeTypeFilters.has(type)}
                    className="chip chip-small"
                  >
                    <span
                      className="inline-block w-4 h-0.5"
                      style={{
                        backgroundColor: stroke,
                        borderTop: style.strokeDasharray ? `2px dashed ${stroke}` : undefined,
                        height: style.strokeDasharray ? 0 : 2,
                      }}
                    />
                    <span style={{ color: edgeTypeFilters.has(type) && (colorMode === 'default' || colorMode === 'dark') ? stroke : undefined }}>
                      {edgeLabel(type, (k, f) => t(k, f))}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
