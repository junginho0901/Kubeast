import { InfoSection, Th, Tx } from '../DetailCommon'
import { formatLabelSelector } from './workloadInfoFormatters'
import { Table, TableBody, TableHead } from '@/components/ui/Table'

interface Props {
  affinity: Record<string, any> | undefined
  topologySpreadConstraints: any[]
}

export default function WorkloadAffinity({ affinity, topologySpreadConstraints }: Props) {
  const hasAffinity = affinity && Object.keys(affinity).length > 0

  return (
    <>
      {hasAffinity && (
        <InfoSection title="Affinity">
          <div className="space-y-3">
            {affinity!.nodeAffinity && (
              <div className="space-y-1">
                <div className="text-xs font-medium text-fg-neutral-muted"><Tx>Node affinity</Tx></div>
                {affinity!.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms && (
                  <div className="space-y-1">
                    <div className="text-xs text-fg-neutral-subtle"><Tx>Required</Tx></div>
                    {(affinity!.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms as any[]).map((term: any, tIdx: number) => (
                      <div key={`req-term-${tIdx}`} className="text-xs text-fg-neutral pl-2 break-words">
                        {Array.isArray(term.matchExpressions) && term.matchExpressions.map((expr: any, eIdx: number) => (
                          <div key={`req-expr-${eIdx}`}>
                            {expr.key || '?'} {expr.operator || '?'} [{Array.isArray(expr.values) ? expr.values.join(', ') : ''}]
                          </div>
                        ))}
                        {Array.isArray(term.matchFields) && term.matchFields.map((field: any, fIdx: number) => (
                          <div key={`req-field-${fIdx}`}>
                            {field.key || '?'} {field.operator || '?'} [{Array.isArray(field.values) ? field.values.join(', ') : ''}]
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
                {Array.isArray(affinity!.nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution) && affinity!.nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs text-fg-neutral-subtle"><Tx>Preferred</Tx></div>
                    {(affinity!.nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution as any[]).map((pref: any, pIdx: number) => (
                      <div key={`pref-${pIdx}`} className="text-xs text-fg-neutral pl-2 break-words">
                        <span className="text-fg-neutral-muted">weight={pref.weight ?? '?'}</span>{' '}
                        {Array.isArray(pref.preference?.matchExpressions) && pref.preference.matchExpressions.map((expr: any, eIdx: number) => (
                          <span key={`pref-expr-${eIdx}`}>
                            {expr.key || '?'} {expr.operator || '?'} [{Array.isArray(expr.values) ? expr.values.join(', ') : ''}]
                          </span>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {affinity!.podAffinity && (
              <div className="space-y-1">
                <div className="text-xs font-medium text-fg-neutral-muted"><Tx>Pod affinity</Tx></div>
                {Array.isArray(affinity!.podAffinity.requiredDuringSchedulingIgnoredDuringExecution) && affinity!.podAffinity.requiredDuringSchedulingIgnoredDuringExecution.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs text-fg-neutral-subtle"><Tx>Required</Tx></div>
                    {(affinity!.podAffinity.requiredDuringSchedulingIgnoredDuringExecution as any[]).map((term: any, tIdx: number) => (
                      <div key={`pa-req-${tIdx}`} className="text-xs text-fg-neutral pl-2 break-words">
                        <div>topologyKey: {term.topologyKey || '-'}</div>
                        <div>selector: {formatLabelSelector(term.labelSelector)}</div>
                      </div>
                    ))}
                  </div>
                )}
                {Array.isArray(affinity!.podAffinity.preferredDuringSchedulingIgnoredDuringExecution) && affinity!.podAffinity.preferredDuringSchedulingIgnoredDuringExecution.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs text-fg-neutral-subtle"><Tx>Preferred</Tx></div>
                    {(affinity!.podAffinity.preferredDuringSchedulingIgnoredDuringExecution as any[]).map((pref: any, pIdx: number) => (
                      <div key={`pa-pref-${pIdx}`} className="text-xs text-fg-neutral pl-2 break-words">
                        <span className="text-fg-neutral-muted">weight={pref.weight ?? '?'}</span>{' '}
                        topologyKey: {pref.podAffinityTerm?.topologyKey || '-'}, selector: {formatLabelSelector(pref.podAffinityTerm?.labelSelector)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {affinity!.podAntiAffinity && (
              <div className="space-y-1">
                <div className="text-xs font-medium text-fg-neutral-muted"><Tx>Pod anti-affinity</Tx></div>
                {Array.isArray(affinity!.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution) && affinity!.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs text-fg-neutral-subtle"><Tx>Required</Tx></div>
                    {(affinity!.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution as any[]).map((term: any, tIdx: number) => (
                      <div key={`paa-req-${tIdx}`} className="text-xs text-fg-neutral pl-2 break-words">
                        <div>topologyKey: {term.topologyKey || '-'}</div>
                        <div>selector: {formatLabelSelector(term.labelSelector)}</div>
                      </div>
                    ))}
                  </div>
                )}
                {Array.isArray(affinity!.podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution) && affinity!.podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs text-fg-neutral-subtle"><Tx>Preferred</Tx></div>
                    {(affinity!.podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution as any[]).map((pref: any, pIdx: number) => (
                      <div key={`paa-pref-${pIdx}`} className="text-xs text-fg-neutral pl-2 break-words">
                        <span className="text-fg-neutral-muted">weight={pref.weight ?? '?'}</span>{' '}
                        topologyKey: {pref.podAffinityTerm?.topologyKey || '-'}, selector: {formatLabelSelector(pref.podAffinityTerm?.labelSelector)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </InfoSection>
      )}

      {topologySpreadConstraints.length > 0 && (
        <InfoSection title="Topology spread constraints">
          <div className="overflow-x-auto">
            <Table size="dense" className="min-w-[560px] text-left">
              <TableHead>
                <tr className="text-xs text-fg-neutral-subtle border-b border-stroke-neutral-faint">
                  <Th className="py-1.5 pr-3">Max skew</Th>
                  <Th className="py-1.5 pr-3">Topology key</Th>
                  <Th className="py-1.5 pr-3">When unsatisfiable</Th>
                  <Th className="py-1.5">Label selector</Th>
                </tr>
              </TableHead>
              <TableBody divided={false} className="text-fg-neutral">
                {topologySpreadConstraints.map((tsc: any, idx: number) => (
                  <tr key={`tsc-${idx}`} className="border-b border-stroke-neutral-faint/50">
                    <td className="py-1.5 pr-3 font-mono">{tsc.maxSkew ?? '-'}</td>
                    <td className="py-1.5 pr-3 font-mono">{tsc.topologyKey || '-'}</td>
                    <td className="py-1.5 pr-3">{tsc.whenUnsatisfiable || '-'}</td>
                    <td className="py-1.5 font-mono">{formatLabelSelector(tsc.labelSelector)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        </InfoSection>
      )}
    </>
  )
}
