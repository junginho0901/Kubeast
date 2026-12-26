import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Siren } from '@/components/ui/icons'

import type { Investigation } from '@/services/api/investigations'
import { useAIContext } from '@/hooks/useAIContext'
import { AIMarkdown } from '@/components/AIMarkdown'
import { InvestigationResultView } from '@/components/InvestigationResultView'
import { InvestigationServiceContext } from '@/components/InvestigationServiceContext'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableHead } from '@/components/ui/Table'
import { TagGroup } from '@/components/ui/TagGroup'
import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { ExploreLinksOf } from '@/components/ChatExploreLinks'
import { ChatAnswerClusterContext } from '@/contexts/ChatAnswerClusterContext'
import { formatWhen } from '@/pages/admin/accessRequestFormat'
import { duration, investigationTone, severityClass, skipReason } from '@/utils/investigationFormat'
import { reportLayer } from '@/utils/investigationResult'
import { Divider } from '@/components/ui/Divider'


// One alert investigation report (Admin → Investigations, and the Alerts inbox for whoever reads that cluster).
// Every fetch writes ai.investigation.view server-side, so it is not retried. The report text came from a model
// that read an external alert, so it is rendered as Markdown without raw HTML.

export default function InvestigationReportModal({ id, load, onClose }: {
  id: string
  // where the report comes from: the admin list or the alert's inbox row
  load: () => Promise<Investigation>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  // no retry: a 403/404/503 is the answer, and every fetch writes an audit row
  const { data, isLoading, error } = useQuery<Investigation>({
    queryKey: ['investigations', 'one', id],
    queryFn: load,
    retry: false,
    staleTime: Infinity,
  })
  useAIContext(data ? { ...reportLayer(data), part: false } : null, [data])
  // The investigator has one identity; the first call that reached the cluster shows it.
  const ranAs = data?.tool_calls.find((c) => c.access?.impersonation)?.access

  return (
    <Dialog
      title={data ? data.alertname || id : tr('investigations.report', 'Report')}
      subtitle={data ? `${data.cluster}${data.namespace ? ' / ' + data.namespace : ''} · ${formatWhen(data.received_at)}` : undefined}
      icon={<Siren className="w-5 h-5 text-fg-neutral-muted" />}
      size="lg"
      body="scroll"
      onClose={onClose}
      testId="investigation-modal"
      footer={
        <ActionButton size="small" className="hit-area-40" onClick={onClose}>
          {tr('common.close', 'Close')}
        </ActionButton>
      }
    >
      {isLoading && <LoadingSection size={24} label={tr('investigations.loading', 'Loading…')} />}
      {error && (
        <ResultSection size="small" tone="critical" data-testid="investigation-error" title={tr('investigations.loadFailed', 'Could not open the report. Try again.')} />
      )}
      {data && (
        // the object links of the report name objects of the cluster it was made for
        <ChatAnswerClusterContext.Provider value={data.cluster || null}>
        <div className="space-y-5">
          <TagGroup
            size="t2"
            className="flex flex-wrap gap-x-3 gap-y-1"
            data-testid="investigation-meta"
            items={[
              { key: 'status', label: <>{tr('investigations.meta.status', 'Status')}: <Badge tone={investigationTone[data.status] ?? 'neutral'}>{tr(`investigations.status.${data.status}`, data.status)}</Badge></> },
              { key: 'severity', label: <>{tr('investigations.meta.severity', 'Severity')}: <span className={severityClass[data.severity] ?? 'text-fg-neutral'}>{data.severity || '-'}</span></> },
              !!data.model && { key: 'model', label: <>{tr('investigations.meta.model', 'Model')}: <span className="text-fg-neutral">{data.model}</span></> },
              { key: 'tokens', label: <>{tr('investigations.meta.tokens', 'Tokens')}: <span className="text-fg-neutral">{data.prompt_tokens ?? '-'} + {data.completion_tokens ?? '-'}</span></> },
              { key: 'steps', label: <>{tr('investigations.meta.steps', 'Model calls')}: <span className="text-fg-neutral">{data.iterations}</span></> },
              { key: 'duration', label: <>{tr('investigations.meta.duration', 'Duration')}: <span className="text-fg-neutral">{duration(data.duration_ms)}</span></> },
              { key: 'repeats', label: <>{tr('investigations.meta.repeats', 'Repeats')}: <span className="text-fg-neutral">{data.repeat_count}</span></> },
            ]}
          />

          {data.status === 'failed' && data.error && (
            <Callout tone="critical">{data.error}</Callout>
          )}
          {data.status === 'skipped' && (
            <Callout tone="warning" data-testid="investigation-skip-reason">
              {skipReason(data, tr).text}
            </Callout>
          )}

          {data.service_context && <InvestigationServiceContext context={data.service_context} />}

          {data.report && (
            <section>
              <h3 className="mb-2 text-label-title text-fg-neutral-muted">{tr('investigations.section.report', 'Report')}</h3>
              <div className="prose prose-invert prose-sm max-w-none" data-testid="investigation-report">
                <Divider className="mb-3 not-prose" />
                <AIMarkdown objectLinks>{data.report}</AIMarkdown>
              </div>
            </section>
          )}

          {data.result && <InvestigationResultView result={data.result} toolCalls={data.tool_calls} />}

          <section>
            <h3 className="mb-2 text-label-title text-fg-neutral-muted">{tr('investigations.section.alert', 'Alert')}</h3>
            <div className="grid gap-3 md:grid-cols-2">
              <dl className="min-w-0 border-l border-stroke-neutral-muted pl-3 py-2 text-xs">
                {Object.entries(data.labels).map(([k, v]) => (
                  <div key={k} className="flex flex-wrap gap-2 py-0.5"><dt className="min-w-[110px] text-fg-neutral-subtle [overflow-wrap:anywhere]">{k}</dt><dd className="min-w-0 break-all font-mono text-fg-neutral">{v || '-'}</dd></div>
                ))}
              </dl>
              <dl className="min-w-0 border-l border-stroke-neutral-muted pl-3 py-2 text-xs">
                {Object.entries(data.annotations).map(([k, v]) => (
                  <div key={k} className="flex flex-wrap gap-2 py-0.5"><dt className="min-w-[110px] text-fg-neutral-subtle [overflow-wrap:anywhere]">{k}</dt><dd className="min-w-0 [overflow-wrap:anywhere] text-fg-neutral">{v || '-'}</dd></div>
                ))}
                {Object.keys(data.annotations).length === 0 && <div className="text-fg-neutral-subtle">{tr('common.none', 'None')}</div>}
              </dl>
            </div>
            <div className="mt-2 flex flex-wrap gap-4 text-xs">
              {data.generator_url && <ExternalHttpLink url={data.generator_url}>{tr('investigations.link.source', 'Source query')}</ExternalHttpLink>}
              {data.alertmanager_url && <ExternalHttpLink url={data.alertmanager_url}>{tr('investigations.link.sender', 'Alert sender')}</ExternalHttpLink>}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-label-title text-fg-neutral-muted">
              {tr('investigations.section.tools', 'Tool calls ({{count}})', { count: data.tool_calls.length })}
            </h3>
            {ranAs && (
              <div className="mb-2 text-xs text-fg-neutral-muted" data-testid="investigation-access">
                {tr('investigations.ranAs', 'Read the cluster as {{user}} (groups {{groups}}), read-only.', { user: ranAs.user, groups: (ranAs.groups || []).join(', ') })}
              </div>
            )}
            {data.tool_calls.length === 0 ? (
              <div className="text-xs text-fg-neutral-subtle">{tr('investigations.noTools', 'The model answered without calling a tool.')}</div>
            ) : (
              <div className="overflow-x-auto">
              <Table size="dense" data-testid="investigation-tools">
                <TableHead>
                  <tr>
                    <th className="px-2 py-1 text-left">{tr('investigations.tool.call', 'Call')}</th>
                    <th className="px-2 py-1 text-left">#</th>
                    <th className="px-2 py-1 text-left">{tr('investigations.tool.name', 'Tool')}</th>
                    <th className="px-2 py-1 text-left">{tr('investigations.tool.args', 'Arguments')}</th>
                    <th className="px-2 py-1 text-right">{tr('investigations.tool.result', 'Result')}</th>
                  </tr>
                </TableHead>
                <tbody>
                  {data.tool_calls.map((c, i) => (
                    <tr key={i} className="border-t border-stroke-neutral-muted">
                      <td className="px-2 py-1 font-mono text-fg-neutral-muted" data-testid="investigation-call-number">#{i + 1}</td>
                      <td className="px-2 py-1 text-fg-neutral-subtle">{c.step}</td>
                      <td className="px-2 py-1 font-mono text-fg-neutral">
                        {c.tool}
                        <ExploreLinksOf call={c} compact />
                      </td>
                      <td className="px-2 py-1 font-mono text-fg-neutral-muted"><span className="block max-w-[420px] truncate" title={JSON.stringify(c.args)}>{JSON.stringify(c.args)}</span></td>
                      <td className={`px-2 py-1 text-right whitespace-nowrap ${c.error ? 'text-fg-critical-contrast' : 'text-fg-neutral-muted'}`} title={c.error || undefined}>
                        {c.error ? tr('investigations.tool.error', 'refused') : tr('investigations.tool.chars', '{{n}} chars', { n: c.result_chars ?? 0 })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              </div>
            )}
          </section>
        </div>
        </ChatAnswerClusterContext.Provider>
      )}
    </Dialog>
  )
}
