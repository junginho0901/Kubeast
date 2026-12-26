import { Fragment, useState } from 'react'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Tabs } from '@/components/ui/Tabs'
import { useTranslation } from 'react-i18next'

import { INSPECT_TABS, type Inspect, type InspectTab } from './inspect'
import { formatTime } from '@/utils/time'
import { formatTime as dataTime } from './zoneTime'
import AskNote from './ai/AskNote'
import { RULE_EXPR_MAX, recordingNote } from './ai/notes'
import Cardinality from './Cardinality'
import { recordingRuleYaml, ruleable, ruleDraftProblem } from './recordingRule'
import { Divider } from '@/components/ui/Divider'

const TABS = INSPECT_TABS
type Tab = InspectTab

const when = (v: number | string | undefined): string => (typeof v === 'number' ? dataTime(v * 1000) : (v ?? '-'))

/**
 * The inspector of a panel's read: four tabs made from the answer the panel already holds (inspect.ts). Opening a tab
 * or copying reads nothing from a store.
 */
export default function QueryInspector({ inspect, cluster, panelJson }: { inspect: Inspect; cluster?: string; panelJson?: string }) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<Tab>('request')
  const { stats } = inspect
  return (
    <div className="mt-1" data-testid="query-inspector">
      <Divider className="mb-1" />
      <Tabs
        aria-label={t('dashboards.inspect.tabs')}
        value={tab}
        onValueChange={setTab}
        tabs={TABS.map((k) => ({ value: k, label: t(`dashboards.inspect.${k}`), id: `inspect-tab-${k}`, controls: `inspect-panel-${k}`, testId: `inspect-tab-${k}` }))}
      />
      <div role="tabpanel" id={`inspect-panel-${tab}`} aria-labelledby={`inspect-tab-${tab}`} className="py-1" data-testid={`inspect-panel-${tab}`}>
        {tab === 'request' && (
          <ul className="space-y-0.5">
            {inspect.requests.map((r) => (
              <li key={`${r.refId} ${r.cluster ?? ''}`} className="font-mono [overflow-wrap:anywhere]">
                {r.refId}{r.cluster ? ` · ${r.cluster}` : ''}: {r.skipped ? t('dashboards.inspect.notSent', { reason: r.skipped }) : `${r.kind}${r.instant ? ' instant' : ''} ${when(r.start)} - ${when(r.end)}${r.step ? ` step ${r.step}s` : ''}${r.tookMs === undefined ? '' : ` · ${r.tookMs} ms`}`}
                {r.answer && !r.skipped && (
                  <span className="block text-fg-neutral-muted" data-testid="inspect-answer-span">
                    {t('dashboards.edit.qcard.answerSpan', { from: when(r.answer.from), to: when(r.answer.to) })}{r.answer.stepSec !== undefined ? ` · ${t('dashboards.edit.qcard.answerStep', { step: r.answer.stepSec })}` : ''}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {tab === 'response' && (
          <div>
            <ul className="space-y-0.5">
              {inspect.series.map((s, i) => (
                <li key={`${s.refId}-${i}`} className="font-mono [overflow-wrap:anywhere]">{t('dashboards.inspect.seriesLine', { refId: s.refId, name: s.name, points: s.points, nulls: s.nulls })}</li>
              ))}
            </ul>
            {inspect.series.length === 0 && <p>{t('dashboards.inspect.noSeries')}</p>}
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono" data-testid="inspect-json">{inspect.json}</pre>
            {inspect.jsonCut && <p>{t('dashboards.inspect.jsonCut')}</p>}
            <ActionButton size="xsmall" onClick={() => void navigator.clipboard?.writeText(inspect.json)} data-testid="inspect-copy">{t('dashboards.inspect.copy')}</ActionButton>
          </div>
        )}
        {tab === 'stats' && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3" data-testid="inspect-stats">
            <dt>{t('dashboards.inspect.readAt')}</dt><dd>{stats.readAt ? formatTime(stats.readAt) : '-'}</dd>
            <dt>{t('dashboards.inspect.queries')}</dt><dd>{t('dashboards.inspect.sentOf', { sent: stats.sent, count: stats.queries })}</dd>
            {stats.slowestMs !== undefined && (<><dt>{t('dashboards.inspect.took')}</dt><dd>{t('dashboards.inspect.tookOf', { slowest: stats.slowestMs, total: stats.totalMs })}</dd></>)}
            <dt>{t('dashboards.inspect.series')}</dt><dd>{stats.series}{stats.moreSeries > 0 ? ` (+${stats.moreSeries})` : ''}</dd>
            <dt>{t('dashboards.inspect.points')}</dt><dd>{stats.points}</dd>
            <dt>{t('dashboards.inspect.size')}</dt><dd>{(stats.bytes / 1024).toFixed(1)} KiB</dd>
            {stats.transformedRows !== undefined && (<><dt>{t('dashboards.inspect.rowsAfter')}</dt><dd>{stats.transformedRows}</dd></>)}
            {stats.steps.map((s, i) => (<Fragment key={i}><dt>{s.id}</dt><dd>{t('dashboards.inspect.step', { from: s.rowsIn, to: s.rowsOut })}</dd></Fragment>))}
          </dl>
        )}
        {tab === 'stats' && cluster && inspect.requests.some((r) => r.kind === 'prometheus') && <Cardinality cluster={cluster} />}
        {tab === 'panel' && (
          <div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono" data-testid="inspect-panel-json">{panelJson ?? ''}</pre>
            <ActionButton size="xsmall" onClick={() => void navigator.clipboard?.writeText(panelJson ?? '')} data-testid="inspect-panel-copy">{t('dashboards.inspect.copy')}</ActionButton>
          </div>
        )}
        {tab === 'queries' && (
          <ul className="space-y-0.5">
            {inspect.requests.filter((r) => r.expr).map((r) => (
              <li key={`${r.refId} ${r.cluster ?? ''}`} className="font-mono [overflow-wrap:anywhere]">
                {r.refId}{r.cluster ? ` · ${r.cluster}` : ''}: {r.expr}
                {ruleable(r.kind, r.expr) && (
                  <Accordion title={t('dashboards.inspect.rule')} className="mt-0.5 font-sans" data-testid={`inspect-rule-${r.refId}`}>
                    <p className="text-fg-neutral-muted">{t('dashboards.inspect.ruleHint')}</p>
                    <pre className="overflow-x-auto font-mono">{recordingRuleYaml(r.expr)}</pre>
                    <ActionButton size="xsmall" onClick={() => void navigator.clipboard?.writeText(recordingRuleYaml(r.expr))}>{t('dashboards.inspect.copy')}</ActionButton>
                    <div className="mt-1">
                      <AskNote
                        request={() => ({ task: 'draft_recording_rule', note: recordingNote(r.expr) })} label={t('dashboards.ai.cells.draftRule')} testId={`inspect-rule-ai-${r.refId}`} card
                        disabled={r.expr.length > RULE_EXPR_MAX} validate={(text) => ruleDraftProblem(text, r.expr)}
                      />
                    </div>
                  </Accordion>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
