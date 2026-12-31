// Resource graph 페이지 상단 헤더 (namespace 멀티선택 / 검색 / Group By / Status / 필터 패널)
//
// frontend/src/pages/ResourceGraph.tsx 의 헤더 JSX (namespace 드롭다운 + 검색 +
// Group By + Issues + Filter toggle + Filter panel) 추출. dropdown click-outside
// useEffect 도 자체 보유.

import { Dispatch, ReactNode, SetStateAction, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Chip } from '@/components/ui/Chip'
import { FieldButton } from '@/components/ui/FieldButton'
import { Filter } from '@/components/ui/icons'
import { Menu, MenuDivider, MenuItem } from '@/components/ui/Menu'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import Select from '@/components/ui/Select'
import type { ResourceGraphEdgeType } from '@/services/api'
import {
  ALL_EDGE_TYPES,
  ALL_KINDS,
  GROUP_BYS,
  LABEL_GROUP_BYS,
  edgeLabel,
  edgeStroke,
  chosenChipStroke,
  edgeStyles,
  kindIcon,
  SOURCE_GROUPS,
  type GroupBy,
} from './constants'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import { Divider } from '@/components/ui/Divider'
import { ListHeader } from '@/components/ui/ListHeader'

const GROUP_WORDS: Record<GroupBy, string> = { none: 'No grouping', namespace: 'Namespace', node: 'Node', app: 'Application', 'part-of': 'part-of', instance: 'instance', name: 'name' }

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
  const nsButton = useRef<HTMLButtonElement>(null)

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
    <div className="shrink-0 px-5 py-4 rounded-xl border border-stroke-neutral-muted bg-bg-layer-default">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h1 className="text-screen-title text-fg-neutral">
          {t('resourceGraph.title', 'Resource Graph')}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral-muted tabular-nums">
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
        {/* a fixed width: many namespaces chosen read as the first and a count, so the controls after it stay put */}
        <FieldButton
          ref={nsButton}
          open={isNsDropdownOpen}
          onClick={() => setIsNsDropdownOpen(!isNsDropdownOpen)}
          title={[...selectedNamespaces].join(', ') || undefined}
          data-testid="resource-graph-namespaces"
          className="w-[220px]"
          value={selectedNamespaces.size === 0
            ? t('resourceGraph.selectNamespace', 'Select Namespace...')
            : selectedNamespaces.size === 1
              ? [...selectedNamespaces][0]
              : t('resourceGraph.namespacesChosen', { defaultValue: '{{first}} +{{more}}', first: [...selectedNamespaces][0], more: selectedNamespaces.size - 1 })}
        />
        {isNsDropdownOpen && (
          <Menu
            aria-label={t('resourceGraph.selectNamespace', 'Select Namespace...')}
            anchorRef={nsButton}
            onClose={() => setIsNsDropdownOpen(false)}
            className="min-w-[220px] max-w-[min(360px,90vw)] max-h-[280px] break-all"
          >
            {selectedNamespaces.size > 0 && (
              <MenuItem closeOnSelect={false} onSelect={() => setSelectedNamespaces(new Set())}>
                {t('resourceGraph.clearSelection', 'Clear selection')}
              </MenuItem>
            )}
            {selectedNamespaces.size > 0 && <MenuDivider />}
            {(namespaces || []).map(ns => (
              <MenuItem key={ns.name} closeOnSelect={false} checked={selectedNamespaces.has(ns.name)} onSelect={() => toggleNs(ns.name)}>
                {ns.name}
              </MenuItem>
            ))}
          </Menu>
        )}

        {/* Search */}
        <SearchInput
          value={searchQuery}
          onValueChange={setSearchQuery}
          aria-label={t('resourceGraph.search', 'Search resources…')}
          placeholder={t('resourceGraph.search', 'Search resources…')}
          maxLength={100}
          className="flex-1 min-w-[180px] max-w-xs"
        />

        {/* Group By */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-fg-neutral-muted" aria-hidden="true">{t('dashboard.issues.groupBy', 'Group by')}</span>
          <Select
            className="w-44"
            size="small"
            testId="graph-group-by"
            ariaLabel={t('dashboard.issues.groupBy', 'Group by')}
            value={groupBy}
            onChange={(v) => setGroupBy(v as GroupBy)}
            options={GROUP_BYS.map((val) => ({
              value: val,
              label: t(`resourceGraph.groupBy.${val}`, GROUP_WORDS[val]),
              group: LABEL_GROUP_BYS.has(val) ? t('resourceGraph.groupBy.labels', 'app.kubernetes.io/ labels') : undefined,
              // the group's heading is not read with the option
              hint: LABEL_GROUP_BYS.has(val) ? t('resourceGraph.groupBy.labelHint', 'label') : undefined,
            }))}
          />
        </div>

        {/* Pod grouping: groups of a large owner's pods, or every pod a box */}
        {groupPods && setGroupPods && (
          <div className="flex flex-wrap items-center gap-2" data-testid="pod-grouping">
            <SegmentedControl
              activation="manual"
              aria-label={t('resourceGraph.group.groupPods', 'Group pods')}
              value={groupPods}
              onValueChange={(v) => setGroupPods(v === 'grouped')}
              options={[
                { value: 'grouped', label: t('resourceGraph.group.groupPods', 'Group pods') },
                { value: 'all', label: t('resourceGraph.group.expandAll', 'Expand all') },
              ]}
            />
            {expandedGroups > 0 && collapseGroups && (
              <ActionButton size="small" onClick={collapseGroups} data-testid="collapse-groups">
                {t('resourceGraph.collapseGroups', { defaultValue: 'Collapse groups ({{n}})', n: expandedGroups })}
              </ActionButton>
            )}
          </div>
        )}

        {extra}

        {/* Status filter */}
        <Chip size="medium" onClick={() => setStatusFilter(prev => prev === 'all' ? 'issues' : 'all')} data-on={statusFilter === 'issues'}>
          ⚠ {t('resourceGraph.issuesOnly', 'Issues')}
        </Chip>

        {/* Show related: with Issues or a search on, the boxes joined to what it found stay drawn */}
        {setRelated && (
          <>
            <Chip
              size="medium"
              onClick={() => setRelated(!related)}
              disabled={statusFilter !== 'issues' && !searchQuery}
              selected={related}
              data-testid="show-related"
            >
              {t('resourceGraph.related', 'Show related')}
            </Chip>
            {relatedCounts && (
              <span className="text-xs text-fg-neutral-muted tabular-nums" data-testid="related-count">
                {t('resourceGraph.relatedCount', { defaultValue: '{{matched}} matched, {{shown}} with related', matched: relatedCounts.matched, shown: relatedCounts.shown })}
              </span>
            )}
          </>
        )}

        {/* Filter toggle */}
        <Chip size="medium" onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters} data-on={showFilters} prefixIcon={<Filter className="h-4 w-4" />}>
          {t('resourceGraph.filter', 'Filter')}
        </Chip>

        {canResetLayout && resetLayout && (
          <Chip size="medium" onClick={resetLayout} data-testid="reset-layout">
            {t('resourceGraph.resetLayout', 'Reset layout')}
          </Chip>
        )}
        {toggleTimings && (
          <Chip size="medium" onClick={toggleTimings} selected={!!timingsOpen} data-testid="timings-button">
            {t('resourceGraph.timings.title', 'Performance')}
          </Chip>
        )}
      </div>

      {/* Filter panel */}
      {showFilters && (
        <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
          <Divider className="col-span-full" />
          {/* Source groups */}
          <div>
            <ListHeader className="px-0 py-0 mb-2 text-xs">{t('resourceGraph.sources', 'Sources')}</ListHeader>
            <div className="flex flex-wrap gap-1.5">
              {SOURCE_GROUPS.map(group => {
                const allEnabled = group.kinds.every(k => kindFilters.has(k))
                const someEnabled = group.kinds.some(k => kindFilters.has(k))
                return (
                  <Chip
                    key={group.id}
                    size="tiny"
                    onClick={() => toggleSourceGroup(group.id)}
                    data-on={allEnabled}
                    data-some={someEnabled && !allEnabled}
                  >
                    {group.label}
                  </Chip>
                )
              })}
            </div>
            <div className="flex flex-wrap gap-1 mt-2">
              {ALL_KINDS.map(kind => (
                <Chip
                  key={kind}
                  size="tiny"
                  onClick={() => {
                    setKindFilters(prev => {
                      const next = new Set(prev)
                      if (next.has(kind)) next.delete(kind)
                      else next.add(kind)
                      return next
                    })
                  }}
                  data-on={kindFilters.has(kind)}
                >
                  {kindIcon[kind] || '📄'} {kind}
                </Chip>
              ))}
            </div>
          </div>

          {/* Edge types */}
          <div>
            <ListHeader className="px-0 py-0 mb-2 text-xs">{t('resourceGraph.legend', 'Legend')}</ListHeader>
            <div className="flex flex-wrap gap-1.5">
              {ALL_EDGE_TYPES.map(type => {
                const style = edgeStyles[type]
                const stroke = edgeTypeFilters.has(type) ? chosenChipStroke(type, colorMode) : edgeStroke(type, colorMode)
                return (
                  <Chip
                    key={type}
                    size="tiny"
                    onClick={() => toggleEdgeType(type)}
                    data-on={edgeTypeFilters.has(type)}
                  >
                    <span
                      className="inline-block w-4 h-0.5"
                      style={{
                        backgroundColor: stroke,
                        borderTop: style.strokeDasharray ? `2px dashed ${stroke}` : undefined,
                        height: style.strokeDasharray ? 0 : 2,
                      }}
                    />
                    <span>
                      {edgeLabel(type, (k, f) => t(k, f))}
                    </span>
                  </Chip>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
