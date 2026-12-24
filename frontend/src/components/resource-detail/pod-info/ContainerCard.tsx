import { CircleAlert, CircleCheck, SlidersHorizontal, Terminal } from '@/components/ui/icons'
import ContainerKvRow from './ContainerKvRow'
import {
  formatContainerCommand,
  formatContainerSecurityContext,
  formatProbe,
  normalizeEnvFrom,
  toEntryPairs,
  toMounts,
  toPorts,
} from './podInfoFormatters'
import { fmtTs } from '../detailFormat'
import { useDetailLabel } from '../useDetailLabel'
import { ResourceLink } from '../ResourceLink'
import { Tx } from '../DetailCommon'
import { ValueChip } from '@/components/ui/ValueChip'
import { IconButton } from '@/components/ui/IconButton'
import { Divider } from '@/components/ui/Divider'

interface Props {
  container: any
  index: number
  variant: 'container' | 'init'
  namespace?: string  // envFrom 의 ConfigMap/Secret ResourceLink 용
  onExec?: (name: string) => void
  canExec?: boolean
  execTooltip?: string
  onResize?: (name: string, requests?: { cpu?: string; memory?: string }) => void
  canResize?: boolean
  resizeTooltip?: string
  keyPrefix?: string
}

export default function ContainerCard({
  container: c,
  index: i,
  variant,
  namespace,
  onExec,
  canExec,
  execTooltip,
  onResize,
  canResize,
  resizeTooltip,
  keyPrefix,
}: Props) {
  const state = c.state || {}
  const dl = useDetailLabel()
  const stateFound = Object.keys(state).find(k => state[k])
  const stateKey = stateFound || 'unknown'
  const stateDetail = state[stateKey] || {}
  const ready = c.ready !== undefined ? c.ready : undefined
  const requests = c.requests ?? c?.resources?.requests
  const limits = c.limits ?? c?.resources?.limits
  const mounts = c.volume_mounts ?? c.volumeMounts
  const envCount = typeof c.env_count === 'number'
    ? c.env_count
    : (Array.isArray(c.env) ? c.env.length : undefined)

  const isContainer = variant === 'container'
  const namePrefix = isContainer ? 'container' : 'init'
  const kp = keyPrefix ?? namePrefix

  return (
    <div data-detail-card="" className="space-y-2">
      <Divider className="mb-3" />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="text-sm font-semibold text-fg-neutral wrap-break-word">{c.name || `${namePrefix}-${i + 1}`}</span>
        <div className="flex items-center gap-2">
          {isContainer && canResize && stateKey === 'running' && onResize && (
            <IconButton
              size="tiny"
              aria-label={resizeTooltip ?? ''}
              icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
              onClick={() => onResize(c.name, requests)}
              title={resizeTooltip}
              data-testid={`pod-resize-${c.name}`}
            />
          )}
          {isContainer && canExec && stateKey === 'running' && onExec && (
            <IconButton
              size="tiny"
              aria-label={execTooltip ?? ''}
              icon={<Terminal className="w-3.5 h-3.5" />}
              onClick={() => onExec(c.name)}
              title={execTooltip}
            />
          )}
          {isContainer && ready !== undefined && (
            ready
              ? <CircleCheck role="img" aria-label="Ready" className="w-3.5 h-3.5 text-fg-positive" />
              : <CircleAlert role="img" aria-label="Not ready" className="w-3.5 h-3.5 text-fg-critical" />
          )}
          <span className="text-xs text-fg-neutral-muted">{stateFound ?? dl('unknown')}</span>
        </div>
      </div>
      <div className="divide-y divide-stroke-neutral-faint/70">
        <ContainerKvRow label="Image">
          <span className="font-mono break-all">{c.image || '-'}</span>
        </ContainerKvRow>
        <ContainerKvRow label="Command">
          <span className="font-mono wrap-break-word whitespace-pre-wrap">{formatContainerCommand(c.command, c.args)}</span>
        </ContainerKvRow>
        <ContainerKvRow label="Restarts">
          <span className="font-mono">{String(c.restart_count ?? c.restartCount ?? 0)}</span>
        </ContainerKvRow>
        {stateDetail.reason && (
          <ContainerKvRow label="Reason">
            <span className="text-fg-warning-contrast wrap-break-word">{stateDetail.reason}</span>
          </ContainerKvRow>
        )}
        {stateDetail.message && (
          <ContainerKvRow label="Message">
            <span className="text-fg-critical-contrast wrap-break-word whitespace-pre-wrap">{stateDetail.message}</span>
          </ContainerKvRow>
        )}
        {isContainer && stateDetail.started_at && (
          <ContainerKvRow label="Started">
            <span className="text-fg-neutral">{fmtTs(stateDetail.started_at)}</span>
          </ContainerKvRow>
        )}
        {toPorts(c.ports).length > 0 && (
          <ContainerKvRow label="Ports">
            <div className="flex flex-wrap gap-1">
              {toPorts(c.ports).map((port, idx) => (
                <ValueChip key={`${port}-${idx}`} data-detail-chip="" mono className="break-all">
                  {port}
                </ValueChip>
              ))}
            </div>
          </ContainerKvRow>
        )}
        {toEntryPairs(requests).length > 0 && (
          <ContainerKvRow label="Requests">
            <div className="flex flex-wrap gap-1">
              {toEntryPairs(requests).map(([k, v]) => (
                <ValueChip key={`req-${kp}-${k}`} data-detail-chip="" mono className="break-all">
                  {k}={v}
                </ValueChip>
              ))}
            </div>
          </ContainerKvRow>
        )}
        {toEntryPairs(limits).length > 0 && (
          <ContainerKvRow label="Limits">
            <div className="flex flex-wrap gap-1">
              {toEntryPairs(limits).map(([k, v]) => (
                <ValueChip key={`lim-${kp}-${k}`} data-detail-chip="" mono className="break-all">
                  {k}={v}
                </ValueChip>
              ))}
            </div>
          </ContainerKvRow>
        )}
        {typeof envCount === 'number' && (
          <ContainerKvRow label="Env">
            <span className="text-fg-neutral font-mono">{envCount}</span>
          </ContainerKvRow>
        )}
        {(() => {
          const envFrom = normalizeEnvFrom(c)
          if (envFrom.length === 0) return null
          return (
            <ContainerKvRow label="Env from">
              <div className="flex flex-col gap-1">
                {envFrom.map((ef, idx) => (
                  <div key={`envfrom-${kp}-${idx}`} className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-fg-neutral-muted">{ef.kind}:</span>
                    {namespace ? (
                      <ResourceLink kind={ef.kind} name={ef.name} namespace={namespace} />
                    ) : (
                      <span className="font-mono text-xs">{ef.name}</span>
                    )}
                    {ef.prefix && <span className="text-xs text-fg-neutral-subtle">prefix={ef.prefix}</span>}
                    {ef.optional && <span className="text-xs text-fg-neutral-subtle"><Tx>(optional)</Tx></span>}
                  </div>
                ))}
              </div>
            </ContainerKvRow>
          )
        })()}
        {toMounts(mounts).length > 0 && (
          <ContainerKvRow label="Mounts">
            <div className="flex flex-wrap gap-1">
              {toMounts(mounts).map((mount, idx) => (
                <ValueChip key={`${mount}-${idx}`} data-detail-chip="" mono className="break-all">
                  {mount}
                </ValueChip>
              ))}
            </div>
          </ContainerKvRow>
        )}
        {formatProbe(c.livenessProbe) && (
          <ContainerKvRow label="Liveness probe">
            <span className="font-mono wrap-break-word">{formatProbe(c.livenessProbe)}</span>
          </ContainerKvRow>
        )}
        {formatProbe(c.readinessProbe) && (
          <ContainerKvRow label="Readiness probe">
            <span className="font-mono wrap-break-word">{formatProbe(c.readinessProbe)}</span>
          </ContainerKvRow>
        )}
        {formatProbe(c.startupProbe) && (
          <ContainerKvRow label="Startup probe">
            <span className="font-mono wrap-break-word">{formatProbe(c.startupProbe)}</span>
          </ContainerKvRow>
        )}
        {(() => {
          // backend snake_case + raw spec camelCase 둘 다 처리
          const secRows = formatContainerSecurityContext(c.security_context ?? c.securityContext)
          if (secRows.length === 0) return null
          return (
            <>
              {secRows.map(([label, val]) => (
                <ContainerKvRow key={`sec-${kp}-${label}`} label={label}>
                  <span className="font-mono">{val}</span>
                </ContainerKvRow>
              ))}
            </>
          )
        })()}
      </div>
    </div>
  )
}
