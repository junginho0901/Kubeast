import { Th } from './DetailCommon'
import { deviceRequestRows } from './draText'
import { Table, TableHead, TableBody } from '@/components/ui/Table'

// A ResourceClaim's (or a template's claim spec's) device requests: v1 exactly, or each firstAvailable subrequest.
export function DeviceRequestsTable({ requests }: { requests: unknown }) {
  const rows = deviceRequestRows(requests)
  return (
    <div className="overflow-x-auto">
      <Table size="dense" fixed className="min-w-[500px] max-sm:min-w-[800px]">
        <TableHead>
          <tr>
            <Th className="text-left py-1 w-[20%]">Name</Th>
            <Th className="text-left py-1 w-[20%]">DeviceClass</Th>
            <Th className="text-left py-1 w-[30%]">Selectors</Th>
            <Th className="text-left py-1 w-[10%]">Count</Th>
            <Th className="text-left py-1 w-[20%]">Allocation mode</Th>
          </tr>
        </TableHead>
        <TableBody>
          {rows.map((r, idx) => (
            <tr key={idx} className="text-fg-neutral">
              <td className="py-1 pr-2 wrap-break-word">{r.name}</td>
              <td className="py-1 pr-2 wrap-break-word">{r.deviceClass}</td>
              <td className="py-1 pr-2 wrap-break-word font-mono text-xs">{r.selectors.length > 0 ? r.selectors.join('; ') : '-'}</td>
              <td className="py-1 pr-2">{r.count}</td>
              <td className="py-1 pr-2 wrap-break-word">{r.allocationMode}</td>
            </tr>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
