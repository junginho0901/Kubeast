import { InfoSection, Th, Tx } from '../DetailCommon'
import { fmtPodAge } from '../detailFormat'
import { useDetailLabel } from '../useDetailLabel'
import { ResourceLink } from '../ResourceLink'
import { PodsReadNote } from '../PodsReadNote'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ActionButton } from '@/components/ui/ActionButton'
import { TextField } from '@/components/ui/TextField'
import { Divider } from '@/components/ui/Divider'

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
  // a namespace-limited grant: the rows are the pods of these namespaces only
  scope?: string[]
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
  scope,
  totalPages,
  tr,
}: NodePodsListProps) {
  const dl = useDetailLabel()
  return (
    <InfoSection
      title={tr('nodes.detail.pods', 'Pods')}
      actions={
        <TextField
          size="small"
          value={podFilter}
          onChange={e => setPodFilter(e.target.value)}
          placeholder={dl('Filter...')}
          className="w-36"
        />
      }
    >
      <PodsReadNote pods={{ unread, error }} list="Pods" />
      {unread ? null : (<>
      {scope && (
        <p className="text-xs text-fg-neutral-muted mb-2" data-testid="node-pods-scope"><Tx text="Counts only the pods in your namespaces ({{namespaces}})." values={{ namespaces: scope.join(', ') }} /></p>
      )}
      <div className="overflow-x-auto">
        <Table size="dense" fixed className="min-w-[640px]">
          <TableHead>
            <tr>
              <Th className="text-left py-2 w-[27%]">Name</Th>
              <Th className="text-left py-2 w-[15%]">Namespace</Th>
              <Th className="text-left py-2 w-[8%]">Ready</Th>
              <Th className="text-left py-2 w-[14%]">Status</Th>
              <Th className="text-left py-2 w-[10%]">Restarts</Th>
              <Th className="text-left py-2 w-[17%]">IP</Th>
              <Th className="text-left py-2 w-[9%]">Age</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedPods.map((pod: any) => (
              <tr key={`${pod.namespace}-${pod.name}`} className="text-fg-neutral">
                <td className="py-2 pr-2 font-medium text-fg-neutral"><span className="block truncate"><ResourceLink kind="Pod" name={pod.name} namespace={pod.namespace} /></span></td>
                <td className="py-2 pr-2"><span className="block truncate" title={pod.namespace}>{pod.namespace}</span></td>
                <td className="py-2 pr-2">{pod.ready || '-'}</td>
                <td className="py-2 pr-2"><span className="block truncate" title={pod.status || pod.phase || undefined}>{pod.status || pod.phase || '-'}</span></td>
                <td className="py-2 pr-2">{pod.restart_count ?? 0}</td>
                <td className="py-2 pr-2"><span className="block truncate" title={pod.pod_ip || undefined}>{pod.pod_ip || '-'}</span></td>
                <td className="py-2 pr-2">{fmtPodAge(pod.created_at)}</td>
              </tr>
            ))}
            {pagedPods.length === 0 && <tr><td colSpan={7} className="py-4 text-fg-neutral-muted">{podFilter.trim() ? tr('common.noSearchResults', 'No results found.') : <Tx>None</Tx>}</td></tr>}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-neutral-muted mt-2">
        <Divider tone="subtle" className="w-full" />
        <span>{filteredPods.length === 0 ? <Tx>None</Tx> : `${(podPage - 1) * pageSize + 1}-${Math.min(podPage * pageSize, filteredPods.length)} / ${filteredPods.length}`}</span>
        <div className="flex gap-2">
          <ActionButton onClick={() => setPodPage(p => Math.max(1, p - 1))} disabled={podPage === 1} size="xsmall"><Tx>Prev</Tx></ActionButton>
          <ActionButton onClick={() => setPodPage(p => Math.min(totalPages, p + 1))} disabled={podPage >= totalPages} size="xsmall"><Tx>Next</Tx></ActionButton>
        </div>
      </div>
      </>)}
    </InfoSection>
  )
}
