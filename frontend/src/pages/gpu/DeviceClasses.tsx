import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { RefreshFailure } from '@/components/RefreshFailure'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { useDeviceClassesData } from './device-classes/useDeviceClassesData'
import type { SortKey } from './device-classes/deviceClassesHelpers'
import DeviceClassesTable from './device-classes/DeviceClassesTable'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'

export default function DeviceClasses() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const {
    queryClient,
    isLoading,
    isRefreshing,
    handleRefresh,
    refreshFailure,
    canCreate,
    filteredDeviceClasses,
    sortedDeviceClasses,
    pagedDeviceClasses,
    summary,
    rowsPerPage,
    totalPages,
    tableContainerRef,
    tableBodyRef,
    theadRef,
    firstRowRef,
  } = useDeviceClassesData({ searchQuery, sortKey, sortDir, currentPage })

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  const createDeviceClassYamlTemplate = useMemo(() => {
    return `apiVersion: resource.k8s.io/v1
kind: DeviceClass
metadata:
  name: example-gpu-class
spec:
  selectors:
    - cel:
        expression: "device.driver == 'gpu.nvidia.com'"
`
  }, [])

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('deviceClassesPage.title', 'DeviceClasses')}
        description={tr('deviceClassesPage.subtitle', 'Manage DeviceClass resources for Dynamic Resource Allocation (DRA).')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('deviceClassesPage.create', 'Create DeviceClass')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('deviceClassesPage.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('deviceClassesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <SearchInput size="small" className="shrink-0"
        aria-label={tr('deviceClassesPage.searchPlaceholder', 'Search by device class name…')}
        placeholder={tr('deviceClassesPage.searchPlaceholder', 'Search by device class name…')}
        value={searchQuery}
        onValueChange={setSearchQuery}
      />

      <div className="grid grid-cols-1 gap-3 shrink-0">
        <Stat data-list-summary-card="" label={tr('deviceClassesPage.stats.total', 'Total')} value={summary.total} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('deviceClassesPage.matchCount', '{{count}} device classes matched.', {
            count: filteredDeviceClasses.length,
            suffix: filteredDeviceClasses.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      <DeviceClassesTable
        sortedDeviceClasses={sortedDeviceClasses}
        pagedDeviceClasses={pagedDeviceClasses}
        isLoading={isLoading}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        currentPage={currentPage}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        setCurrentPage={setCurrentPage}
        searching={!!searchQuery.trim()}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
      />

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('deviceClassesPage.createTitle', 'Create DeviceClass from YAML')}
          initialYaml={createDeviceClassYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['gpu', 'deviceclasses'] })
          }}
        />
      )}
    </div>
  )
}
