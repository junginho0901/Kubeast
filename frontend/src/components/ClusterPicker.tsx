import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Server, Check } from 'lucide-react'

import { type ClusterMeta } from '@/services/api/clusters'
import { useCluster } from '@/contexts/ClusterContext'
import { healthDotClass } from '@/utils/clusterHealth'
import { useDismiss } from '@/hooks/useDismiss'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import ClusterMark from './ClusterMark'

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
  const ref = useRef<HTMLDivElement>(null)

  const { data: list } = useClusterList()
  const clusters = list ?? []

  // Close the dropdown on a press outside or Escape.
  useDismiss(open, ref, setOpen)

  const selected: ClusterMeta | undefined = clusters.find((c) => c.id === currentCluster)

  if (list && list.length === 0) {
    return (
      <div className="px-4 py-2 text-xs text-slate-400">
        {tr('cluster.picker.none', 'No accessible cluster')}
      </div>
    )
  }

  return (
    <div ref={ref} className="relative px-4 py-3 border-b border-hairline">
      <button
        type="button"
        data-testid="cluster-picker"
        onClick={() => setOpen((v) => !v)}
        disabled={clusters.length <= 1}
        className="btn btn-secondary flex items-center gap-2 w-full text-left"
        title={tr('cluster.picker.label', 'Cluster')}
      >
        <Server className="w-4 h-4 text-slate-400 shrink-0" />
        <span className={`w-2 h-2 rounded-full shrink-0 ${healthDotClass(selected?.health_status)}`} />
        <span className="flex-1 truncate text-sm text-ink">
          {selected?.display_name ?? currentCluster ?? tr('cluster.picker.select', 'Select cluster')}
        </span>
        <ClusterMark mark={selected?.display_mark} className="shrink-0" />
        {/* "self" says this is the cluster Kubeast runs in — left out when that is already the name */}
        {selected?.is_self_cluster && selected.display_name !== 'self' && (
          <span className="badge badge-neutral shrink-0 px-1.5 py-0.5 text-[10px]">
            self
          </span>
        )}
        {clusters.length > 1 && <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />}
      </button>

      {open && (
        <div className="absolute left-4 right-4 z-30 mt-1 max-h-72 overflow-auto menu">
          {clusters.map((c) => (
            <button
              key={c.id}
              type="button"
              data-testid={`cluster-option-${c.id}`}
              onClick={() => {
                setCurrentCluster(c.id)
                setOpen(false)
              }}
              className="menu-item"
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${healthDotClass(c.health_status)}`} />
              <span className="flex-1 truncate text-ink">{c.display_name}</span>
              <ClusterMark mark={c.display_mark} className="shrink-0" />
              {c.is_self_cluster && (
                <span className="badge badge-neutral px-1.5 py-0.5 text-[10px]">self</span>
              )}
              {c.id === currentCluster && <Check className="w-4 h-4 text-primary-400 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
