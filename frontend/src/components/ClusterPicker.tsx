import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Server, Check } from '@/components/ui/icons'

import { type ClusterMeta } from '@/services/api/clusters'
import { useCluster } from '@/contexts/ClusterContext'
import { healthDotClass } from '@/utils/clusterHealth'
import { useDismiss } from '@/hooks/useDismiss'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import ClusterMark from './ClusterMark'
import { markOf } from './clusterMarkStyle'
import { useSideNavigation } from '@/components/ui/sideNavigationContext'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { PickerPanel, PickerRow } from '@/components/ui/PickerList'
import { RailButton } from '@/components/ui/SideNavigationRail'

// What the icon rail has room for: the initials of a name in parts, else its first four letters
const shortTag = (text: string) => {
  const parts = text.split(/[\s._-]+/).filter(Boolean)
  return (parts.length > 1 ? parts.map((p) => Array.from(p)[0]).join('') : text).slice(0, 4)
}

// Sidebar cluster picker (step 11). Lists only the clusters the user can access
// (accessibleOnly — step 08 filter); selecting one drives ClusterContext, which
// updates ?cluster= and clears cluster-scoped caches (steps 09/10). With no
// accessible cluster it shows guidance; with one it just shows the label. Layout's
// ClusterGate keeps the selection to these clusters.

export default function ClusterPicker() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const { currentCluster, setCurrentCluster } = useCluster()
  const [open, setOpen] = useState(false)
  const { collapsed } = useSideNavigation()
  const ref = useRef<HTMLDivElement>(null)

  const { data: list } = useClusterList()
  const clusters = list ?? []

  // Close the dropdown on a press outside or Escape.
  useDismiss(open, ref, setOpen)

  const selected: ClusterMeta | undefined = clusters.find((c) => c.id === currentCluster)
  const name = selected?.display_name ?? currentCluster ?? tr('cluster.picker.select', 'Select cluster')

  const label = markOf(selected?.display_mark)?.label
  const fullName = label ? `${name}, ${label}` : name

  if (list && list.length === 0) {
    return (
      <div className={collapsed ? 'sr-only' : 'px-4 py-2 text-xs text-fg-neutral-muted'}>
        {tr('cluster.picker.none', 'No accessible cluster')}
      </div>
    )
  }

  const press = {
    'data-testid': 'cluster-picker',
    onClick: () => setOpen((v) => !v),
    disabled: clusters.length <= 1,
    title: collapsed ? `${tr('cluster.picker.label', 'Cluster')}: ${fullName}` : tr('cluster.picker.label', 'Cluster'),
  }
  const face = (
    <>
      {collapsed
        ? <span aria-hidden="true" data-testid="cluster-short" className="max-w-full truncate text-t1 font-bold text-fg-neutral">{shortTag(label ?? name)}</span>
        : <Server className="w-4 h-4 text-fg-neutral-muted shrink-0" />}
      <span className={`w-2 h-2 rounded-full shrink-0 ${collapsed ? 'absolute right-1.5 top-1.5 ' : ''}${healthDotClass(selected?.health_status)}`} />
      <span className={collapsed ? 'sr-only' : 'flex-1 truncate text-sm text-fg-neutral'}>
        {collapsed ? fullName : name}
      </span>
      {!collapsed && <ClusterMark mark={selected?.display_mark} className="shrink-0" />}
      {/* "self" says this is the cluster Kubeast runs in — left out when that is already the name */}
      {!collapsed && selected?.is_self_cluster && selected.display_name !== 'self' && (
        <Badge className="shrink-0 px-1.5 py-0.5 text-t1">self</Badge>
      )}
      {!collapsed && clusters.length > 1 && <ChevronDown className="w-4 h-4 text-fg-neutral-muted shrink-0" />}
    </>
  )

  return (
    <div ref={ref} className={`relative border-b border-stroke-neutral-muted ${collapsed ? 'px-1 py-2' : 'px-4 py-3'}`}>
      {collapsed
        ? <RailButton {...press}>{face}</RailButton>
        : <ActionButton {...press} className="w-full text-left">{face}</ActionButton>}

      {open && (
        <PickerPanel inSidebar className={`absolute z-30 max-h-72 overflow-auto ${collapsed ? 'left-full top-2 ml-1 w-56' : 'left-4 right-4 mt-1'}`}>
          {clusters.map((c) => (
            <PickerRow
              key={c.id}
              data-testid={`cluster-option-${c.id}`}
              onClick={() => {
                setCurrentCluster(c.id)
                setOpen(false)
              }}
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${healthDotClass(c.health_status)}`} />
              <span className="flex-1 truncate text-fg-neutral">{c.display_name}</span>
              <ClusterMark mark={c.display_mark} className="shrink-0" />
              {c.is_self_cluster && (
                <Badge className="px-1.5 py-0.5 text-t1">self</Badge>
              )}
              {c.id === currentCluster && <Check className="w-4 h-4 text-fg-brand shrink-0" />}
            </PickerRow>
          ))}
        </PickerPanel>
      )}
    </div>
  )
}
