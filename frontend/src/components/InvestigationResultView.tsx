import { useTranslation } from 'react-i18next'

import type { InvestigationCallRef, InvestigationResult, InvestigationToolCall, InvestigationVerdict } from '@/services/api/investigations'
import { Badge } from '@/components/ui/Badge'
import { Table, TableHead } from '@/components/ui/Table'
import { formatTime } from '@/utils/time'
import {
  callLabel, checkText, cutText, ledgerOn, notClosedText, notLookedAtText, notVerifiedText, orderedHypotheses, outcomeBadge, outcomeText,
  outcomeWhyText, resultNotes, sourceText, stateBadge, stateText,
} from '@/utils/investigationResult'
import { Divider } from '@/components/ui/Divider'

// The report's result (evidenceCheck or ledger) under the report: model text drawn as plain text, calls by their number.

function Calls({ refs, toolCalls }: { refs: InvestigationCallRef[]; toolCalls: InvestigationToolCall[] }) {
  const { t } = useTranslation()
  if (refs.length === 0) return <span className="text-fg-neutral-subtle">-</span>
  return (
    <span className="flex flex-wrap gap-1">
      {refs.map((r) => (
        <span
          key={r.call}
          className={`rounded-sm border px-1.5 py-0.5 font-mono ${r.failed ? 'border-stroke-critical-weak/60 text-fg-critical-contrast' : 'border-stroke-neutral-muted text-fg-neutral'}`}
          title={JSON.stringify(toolCalls[r.call - 1]?.args ?? {}) + (r.failed ? ` (${t('investigations.tool.error', { defaultValue: 'refused' })})` : '')}
          data-testid="investigation-result-call"
        >
          {callLabel(r)}
        </span>
      ))}
    </span>
  )
}

// Under a list the server cut at what it keeps of it: the first how many of how many it shows (cutText).
function CutNote({ text, testId = 'investigation-result-cut' }: { text: string; testId?: string }) {
  return text ? <div className="mt-1 text-fg-warning-contrast" data-testid={testId}>{text}</div> : null
}

// The outcome the server keeps and its lists, made from the run's calls.
function Outcome({ verdict, toolCalls }: { verdict: InvestigationVerdict; toolCalls: InvestigationToolCall[] }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const why = outcomeWhyText(verdict, tr)
  return (
    <div className="space-y-3" data-testid="investigation-outcome">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-fg-neutral-muted">{tr('investigations.result.outcomeTitle', 'Outcome')}</span>
        {verdict.outcome
          ? <Badge tone={outcomeBadge[verdict.outcome] ?? 'neutral'} data-outcome={verdict.outcome}>{outcomeText(verdict.outcome, tr)}</Badge>
          : <span className="text-fg-neutral-subtle">-</span>}
        {why && <span className="text-fg-warning-contrast break-words" data-testid="investigation-outcome-why">{why}</span>}
      </div>
      {verdict.symptom && (
        <div className="flex flex-wrap items-center gap-2" data-testid="investigation-outcome-symptom">
          <span className="font-semibold text-fg-neutral-muted">{tr('investigations.result.symptom', 'Symptom shown in')}</span>
          <span className="font-mono text-fg-neutral break-all">{verdict.symptom.resource || '-'}</span>
          <Calls refs={verdict.symptom.evidence} toolCalls={toolCalls} />
          <CutNote text={cutText(verdict.symptom.cut?.evidence, tr)} />
        </div>
      )}
      <div>
        <div className="mb-1 font-semibold text-fg-neutral-muted">{tr('investigations.result.lookedAt', 'Looked at')}</div>
        {verdict.looked_at.length === 0 ? <div className="text-fg-neutral-subtle">{tr('common.none', 'None')}</div> : (
          <ul className="space-y-1" data-testid="investigation-looked-at">
            {verdict.looked_at.map((l) => (
              <li key={l.source} className="flex flex-wrap items-center gap-2">
                <span className="text-fg-neutral">{sourceText(l.source, tr)}</span>
                <Calls refs={l.calls} toolCalls={toolCalls} />
                <CutNote text={cutText(l.cut?.calls, tr)} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <div className="mb-1 font-semibold text-fg-neutral-muted">{tr('investigations.result.checkedNormal', 'Checked and normal')}</div>
        {verdict.checked_normal.length === 0 ? <div className="text-fg-neutral-subtle">{tr('common.none', 'None')}</div> : (
          <ul className="space-y-1" data-testid="investigation-checked-normal">
            {verdict.checked_normal.map((c, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-fg-neutral break-all">{checkText(c)}</span>
                {c.since && c.until && <span className="text-fg-neutral-muted">{`${formatTime(c.since)} – ${formatTime(c.until)}`}</span>}
                <Calls refs={[{ call: c.call, tool: c.tool }]} toolCalls={toolCalls} />
                {c.partial && <span className="text-fg-warning-contrast break-words">{tr('investigations.result.partialCheck', 'read in part: {{reason}}', { reason: c.partial })}</span>}
              </li>
            ))}
          </ul>
        )}
        <CutNote text={cutText(verdict.cut?.checked_normal, tr)} />
      </div>
      <div>
        <div className="mb-1 font-semibold text-fg-neutral-muted">{tr('investigations.result.notLookedAt', 'Not looked at')}</div>
        {verdict.not_looked_at.length === 0 ? <div className="text-fg-neutral-subtle">{tr('common.none', 'None')}</div> : (
          <ul className="space-y-1 text-fg-neutral" data-testid="investigation-not-looked-at">
            {verdict.not_looked_at.map((n, i) => <li key={i} className="break-words">{notLookedAtText(n, tr)}</li>)}
          </ul>
        )}
        <CutNote text={cutText(verdict.cut?.not_looked_at, tr)} />
      </div>
    </div>
  )
}

export function InvestigationResultView({ result, toolCalls }: { result: InvestigationResult; toolCalls: InvestigationToolCall[] }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const notes = resultNotes(result, tr)
  const hypotheses = orderedHypotheses(result)
  const withLedger = ledgerOn(result)

  return (
    <section data-testid="investigation-result">
      <h3 className="mb-2 text-label-title text-fg-neutral-muted">
        {withLedger ? tr('investigations.result.title', 'Result and hypotheses') : tr('investigations.result.titleCauses', 'Result')}
      </h3>
      <div className="min-w-0 space-y-3 text-xs">
        <Divider className="mb-3" />
        {notes.map((n) => (
          <div key={n} className={result.status === 'ok' ? 'text-fg-neutral-muted' : 'text-fg-warning-contrast'} data-testid="investigation-result-note">{n}</div>
        ))}
        {result.verdict && <Outcome verdict={result.verdict} toolCalls={toolCalls} />}
        {result.status === 'ok' && (
          <>
            {result.no_fault === true && !result.verdict && (
              <div className="text-fg-neutral" data-testid="investigation-result-nofault">{tr('investigations.result.noFault', 'The report finds no fault.')}</div>
            )}
            {result.causes.length > 0 && (
              <div>
                <div className="mb-1 font-semibold text-fg-neutral-muted">{tr('investigations.result.causes', 'Causes')}</div>
                <ul className="space-y-1" data-testid="investigation-result-causes">
                  {result.causes.map((c, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-fg-neutral break-all">{c.resource || '-'}</span>
                      {c.kind && <span className="text-fg-neutral-muted">{c.kind}</span>}
                      {c.started_at && <span className="text-fg-neutral-muted">{tr('investigations.result.started', 'from {{at}}', { at: formatTime(c.started_at) })}</span>}
                      <Calls refs={c.evidence} toolCalls={toolCalls} />
                      {c.cut?.evidence && (
                        <span className="text-fg-warning-contrast" data-testid="investigation-cause-calls-cut">{cutText(c.cut.evidence, tr)}</span>
                      )}
                      {c.verified === false && (
                        <Badge tone="warning" data-testid="investigation-cause-unverified">{notVerifiedText(c, tr)}</Badge>
                      )}
                    </li>
                  ))}
                </ul>
                <CutNote text={cutText(result.cut?.causes, tr)} />
              </div>
            )}
            {result.path.length > 0 && (
              <div>
                <div className="mb-1 font-semibold text-fg-neutral-muted">{tr('investigations.result.path', 'Path (cause → symptom)')}</div>
                <div className="font-mono text-fg-neutral break-all" data-testid="investigation-result-path">{result.path.join(' → ')}</div>
                <CutNote text={cutText(result.cut?.path, tr)} />
              </div>
            )}
            {result.ruled_out.length > 0 && (
              <div>
                <div className="mb-1 font-semibold text-fg-neutral-muted">{tr('investigations.result.ruledOut', 'Ruled out')}</div>
                <div className="font-mono text-fg-neutral break-all" data-testid="investigation-result-ruled-out">{result.ruled_out.join(', ')}</div>
                <CutNote text={cutText(result.cut?.ruled_out, tr)} />
              </div>
            )}
            {withLedger && <div>
              <div className="mb-1 font-semibold text-fg-neutral-muted">
                {tr('investigations.result.hypotheses', 'Hypotheses ({{count}})', { count: hypotheses.length })}
              </div>
              {hypotheses.length === 0 ? (
                <div className="text-fg-neutral-subtle">{tr('common.none', 'None')}</div>
              ) : (
                <div className="overflow-x-auto">
                <Table size="dense" minWidth="36rem" data-testid="investigation-hypotheses" data-list-bounded="the hypotheses of one report, at most 12">
                  <TableHead>
                    <tr>
                      <th className="px-2 py-1 text-left">{tr('investigations.result.col.hypothesis', 'Hypothesis')}</th>
                      <th className="px-2 py-1 text-left">{tr('investigations.result.col.state', 'State')}</th>
                      <th className="px-2 py-1 text-left">{tr('investigations.result.col.for', 'For')}</th>
                      <th className="px-2 py-1 text-left">{tr('investigations.result.col.against', 'Against')}</th>
                    </tr>
                  </TableHead>
                  <tbody>
                    {hypotheses.map((h, i) => (
                      <tr key={`${h.id}-${i}`} className="border-t border-stroke-neutral-muted align-top" data-state={h.state}>
                        <td className="px-2 py-1">
                          <div className="text-fg-neutral break-words">{h.statement || '-'}</div>
                          {h.resource && <div className="font-mono text-fg-neutral-muted break-all">{h.resource}</div>}
                        </td>
                        <td className="px-2 py-1">
                          <Badge tone={stateBadge[h.state] ?? 'neutral'}>{stateText(h.state, tr)}</Badge>
                          {h.blocked && (
                            <div className="mt-1 text-fg-neutral-muted break-words">{tr('investigations.result.blockedBecause', 'Blocked: {{reason}}', { reason: h.blocked })}</div>
                          )}
                          {!h.closed && <div className="mt-1 text-fg-warning-contrast break-words" data-testid="investigation-hypothesis-open">{notClosedText(h, tr)}</div>}
                        </td>
                        <td className="px-2 py-1">
                          <Calls refs={h.for} toolCalls={toolCalls} />
                          <CutNote text={cutText(h.cut?.for, tr)} testId="investigation-hypothesis-calls-cut" />
                        </td>
                        <td className="px-2 py-1">
                          <Calls refs={h.against} toolCalls={toolCalls} />
                          <CutNote text={cutText(h.cut?.against, tr)} testId="investigation-hypothesis-calls-cut" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
                </div>
              )}
              <CutNote text={cutText(result.cut?.hypotheses, tr)} />
            </div>}
          </>
        )}
      </div>
    </section>
  )
}
