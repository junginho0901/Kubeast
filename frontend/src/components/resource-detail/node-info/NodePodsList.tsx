import { InfoSection, Th, Tx } from '../DetailCommon'
import { fmtPodAge } from '../detailFormat'
import { useDetailLabel } from '../useDetailLabel'
import { ResourceLink } from '../ResourceLink'
import { PodsReadNote } from '../PodsReadNote'

interface NodePodsListProps {
  podFilter: string
  setPodFilter: (v: string) => void
  filteredPods: any[]
  pagedPods: any[]
  podPage: number
  setPodPage: (updater: (p: number) => number) => void
  pageSize: number
  // the pods were not read (on the way, failed or refused): no rows, no "None", the reason
  unread: boolean
  error: unknown
  totalPages: number
  tr: (key: string, fallback: string, opts?: Record<string, any>) => string
}

export default function NodePodsList({
  podFilter,
  setPodFilter,
  filteredPods,
  pagedPods,
  podPage,
  setPodPage,
  pageSize,
  unread,
  error,
  totalPages,
  tr,
}: NodePodsListProps) {
  const dl = useDetailLabel()
  return (
    <InfoSection
      title={tr('nodes.detail.pods', 'Pods')}
      actions={
        <input
          type="text"
          value={podFilter}
          onChange={e => setPodFilter(e.target.value)}
          placeholder={dl('Filter...')}
          className="h-8 bg-slate-800 border border-control rounded-lg px-2 text-xs text-slate-200 placeholder:text-slate-500 w-36"
        />
      }
    >
      <PodsReadNote pods={{ unread, error }} list="Pods" />
      {unread ? null : (<>
      <div className="overflow-x-auto">
        <table className="w-full text-xs min-w-[640px] table-fixed">
          <thead className="text-slate-400">
            <tr>
              <Th className="text-left py-2 w-[27%]">Name</Th>
              <Th className="text-left py-2 w-[15%]">Namespace</Th>
              <Th className="text-left py-2 w-[8%]">Ready</Th>
              <Th className="text-left py-2 w-[14%]">Status</Th>
              <Th className="text-left py-2 w-[10%]">Restarts</Th>
              <Th className="text-left py-2 w-[17%]">IP</Th>
              <Th className="text-left py-2 w-[9%]">Age</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {pagedPods.map((pod: any) => (
              <tr key={`${pod.namespace}-${pod.name}`} className="text-slate-200">
                <td className="py-2 pr-2 font-medium text-ink"><span className="block truncate"><ResourceLink kind="Pod" name={pod.name} namespace={pod.namespace} /></span></td>
                <td className="py-2 pr-2"><span className="block truncate" title={pod.namespace}>{pod.namespace}</span></td>
                <td className="py-2 pr-2">{pod.ready || '-'}</td>
                <td className="py-2 pr-2"><span className="block truncate" title={pod.status || pod.phase || undefined}>{pod.status || pod.phase || '-'}</span></td>
                <td className="py-2 pr-2">{pod.restart_count ?? 0}</td>
                <td className="py-2 pr-2"><span className="block truncate" title={pod.pod_ip || undefined}>{pod.pod_ip || '-'}</span></td>
                <td className="py-2 pr-2">{fmtPodAge(pod.created_at)}</td>
              </tr>
            ))}
            {pagedPods.length === 0 && <tr><td colSpan={7} className="py-4 text-slate-400">{podFilter.trim() ? tr('common.noSearchResults', 'No results found.') : <Tx>None</Tx>}</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 pt-1 border-t border-slate-800 mt-2">
        <span>{filteredPods.length === 0 ? <Tx>None</Tx> : `${(podPage - 1) * pageSize + 1}-${Math.min(podPage * pageSize, filteredPods.length)} / ${filteredPods.length}`}</span>
        <div className="flex gap-2">
          <button onClick={() => setPodPage(p => Math.max(1, p - 1))} disabled={podPage === 1} className="px-2 py-1 rounded-lg border border-control disabled:opacity-40"><Tx>Prev</Tx></button>
          <button onClick={() => setPodPage(p => Math.min(totalPages, p + 1))} disabled={podPage >= totalPages} className="px-2 py-1 rounded-lg border border-control disabled:opacity-40"><Tx>Next</Tx></button>
        </div>
      </div>
      </>)}
    </InfoSection>
  )
}
