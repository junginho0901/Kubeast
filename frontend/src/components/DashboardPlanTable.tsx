import { useTranslation } from 'react-i18next'
import { Box } from '@/components/ui/Box'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table, TableHead } from '@/components/ui/Table'

import { useAIContext } from '@/hooks/useAIContext'
import { useModulesOn } from '@/modules/useModulesOn'
import { formatValue, formattedText } from '@/utils/valueFormat'

import { DashboardPlanNotes } from './DashboardPlanNotes'
import { FIELD_NAMES, heldPlans, planLayer, PROBLEM_CHECKS, spanText, type DashboardPlan, type PlanField, type PlanQuery, type PlanValue, type PlanVariable, namesLine } from './dashboardPlan'

// The stores' names as the screens write them.
const STORE_NAMES: Record<string, string> = { prometheus: 'Prometheus', loki: 'Loki', victorialogs: 'VictoriaLogs' }

// The plan of a dashboard the AI builder writes (dashboardPlan.ts): on the approval card of its write when the check
// passed, and under the call when the check kept it from a card. Words for each check and change, never a colour alone;
// the table scrolls inside its own region, which the keyboard reaches.

const checkClass = (check: string) =>
  check === 'ok' ? 'text-fg-positive-contrast' : PROBLEM_CHECKS.has(check) ? 'text-fg-critical' : 'text-fg-neutral-subtle'

function CheckCell({ query, unit }: { query: PlanQuery; unit: string }) {
  const { t } = useTranslation()
  const word = query.check === 'ok'
    ? t('aiChat.plan.series', { count: query.series, defaultValue: 'Data: {{count}} series' })
    : t(`aiChat.plan.checks.${query.check}`, query.check)
  const now = (query.now ?? []).map((n) => [...Object.values(n.labels), formattedText(formatValue(n.value, unit))].join(' ')).join(', ')
  return (
    <td className={`px-2 py-1 align-top ${checkClass(query.check)}`} data-check={query.check}>
      <span className="font-medium">{PROBLEM_CHECKS.has(query.check) ? '✗ ' : query.check === 'ok' ? '✓ ' : ''}{word}</span>
      {now && <span className="block text-fg-neutral [overflow-wrap:anywhere]" data-testid="dashboard-plan-now">{query.series > (query.now?.length ?? 0)
        ? t('aiChat.plan.nowLargest', { shown: query.now?.length, values: now, defaultValue: 'The check read (the largest {{shown}}): {{values}}' })
        : t('aiChat.plan.now', { values: now, defaultValue: 'The check read: {{values}}' })}</span>}
      {query.message && <span className="block text-fg-neutral [overflow-wrap:anywhere]">{query.message}</span>}
    </td>
  )
}

// What the check's read of a query variable found, on its line under Variables.
function VariableCheck({ variable }: { variable: PlanVariable }) {
  const { t } = useTranslation()
  const check = variable.check ?? ''
  const word = check === 'ok'
    ? variable.truncated
      ? t('aiChat.plan.valuesOver', { count: variable.values ?? 0, defaultValue: 'Data: more than {{count}} values' })
      : t('aiChat.plan.values', { count: variable.values ?? 0, defaultValue: 'Data: {{count}} values' })
    : t(`aiChat.plan.checks.${check}`, check)
  return (
    <span className={checkClass(check)} data-variable-check={check}>
      {' · '}<span className="font-medium">{PROBLEM_CHECKS.has(check) ? '✗ ' : check === 'ok' ? '✓ ' : ''}{word}</span>
      {variable.message && <span className="text-fg-neutral"> ({variable.message})</span>}
    </span>
  )
}

// A field's value with what it leaves out counted: the items past those shown and the letters past its text.
function FieldValue({ value }: { value: PlanValue }) {
  const { t } = useTranslation()
  return (
    <>
      <code className="text-fg-neutral">{value.text || '-'}</code>
      {value.cut ? <span className="text-fg-neutral-muted"> {t('aiChat.plan.cut', { count: value.cut, defaultValue: 'and {{count}} more characters' })}</span> : null}
      {value.more ? <span className="text-fg-neutral-muted"> {t('aiChat.plan.moreItems', { count: value.more, defaultValue: 'and {{count}} more' })}</span> : null}
    </>
  )
}

// The values of "Others can" are the service's words: shown as the settings name them.
const namedValue = (t: (key: string, fallback: string) => string, field: string, value: PlanValue): PlanValue => {
  if (field !== 'edit_access') return value
  if (value.text === 'owner') return { text: t('aiChat.plan.editAccess.owner', 'View only') }
  return value.text === 'inherit' ? { text: t('aiChat.plan.editAccess.inherit', 'Edit') } : value
}

// One field a write sets or changes besides panels and variables: its name, its value, and for a change the value it
// had and the change.
function FieldRow({ field }: { field: PlanField }) {
  const { t } = useTranslation()
  return (
    <li className="[overflow-wrap:anywhere]" data-field={field.field}>
      <span className="text-fg-neutral-muted">{FIELD_NAMES.includes(field.field) ? t(`aiChat.plan.fields.${field.field}`, field.field) : <code>{field.field}</code>}</span>
      {': '}
      {field.after ? <FieldValue value={namedValue(t, field.field, field.after)} /> : '-'}
      {field.before && <span className="text-fg-neutral-muted"> ({t('aiChat.plan.was', 'was')} <FieldValue value={namedValue(t, field.field, field.before)} />)</span>}
      {field.change && <span className="text-fg-neutral-muted"> · {t(`aiChat.plan.changes.${field.change}`, field.change)}</span>}
    </li>
  )
}

const REPORT_LISTS = ['preserved', 'dropped'] as const
const REPORT_FINDINGS = ['adjusted', 'unsupported'] as const

// What the import's conversion did with each key of the Grafana document, as the import screen's report lists them: the
// counts, and the first of each list.
function ImportReportBlock({ report }: { report: NonNullable<DashboardPlan['report']> }) {
  const { t } = useTranslation()
  return (
    <div data-testid="dashboard-plan-report">
      <h4 className="font-medium text-fg-neutral">{t('aiChat.plan.report.title', 'Conversion report')}</h4>
      <p className="text-fg-neutral-muted">{t('aiChat.plan.report.panels', { count: report.panels, defaultValue: 'Panels converted: {{count}}. Their queries are not run before the import.' })}</p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {REPORT_LISTS.map((k) => (
          <li key={k} data-report={k} className="[overflow-wrap:anywhere]">
            <span className="text-fg-neutral-muted">{t(`aiChat.plan.report.${k}`, k)}</span>: {report.counts[k]}
            {report[k].length > 0 && <> <code className="text-fg-neutral">{report[k].join(', ')}</code></>}
            {report.counts[k] > report[k].length && <span className="text-fg-neutral-muted"> {t('aiChat.plan.moreItems', { count: report.counts[k] - report[k].length, defaultValue: 'and {{count}} more' })}</span>}
          </li>
        ))}
        {!!report.counts.filled && (
          <li data-report="filled">
            <span className="text-fg-neutral-muted">{t('aiChat.plan.report.filled', 'Grafana defaults written')}</span>: {report.counts.filled}
          </li>
        )}
        {REPORT_FINDINGS.map((k) => (
          <li key={k} data-report={k} className="[overflow-wrap:anywhere]">
            <span className="text-fg-neutral-muted">{t(`aiChat.plan.report.${k}`, k)}</span>: {report.counts[k]}
            {report[k].map((f) => <span key={f.path} className="block pl-3"><code className="text-fg-neutral">{f.path}</code> {f.reason}</span>)}
            {report.counts[k] > report[k].length && <span className="block pl-3 text-fg-neutral-muted">{t('aiChat.plan.moreItems', { count: report.counts[k] - report[k].length, defaultValue: 'and {{count}} more' })}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

// The templates that already draw what a plan asks for, with a link to each while the dashboards module is on: a plan
// of an older conversation outlives the module being turned off.
function TemplatesNote({ templates }: { templates: DashboardPlan['templates'] }) {
  const { t } = useTranslation()
  const modules = useModulesOn()
  if (!modules.known || !modules.names.includes('dashboards')) return null
  return (
    <p className="text-fg-neutral-muted" data-testid="dashboard-plan-templates">
      {t('aiChat.plan.templates', { names: templates.map((x) => x.title).join(', '), defaultValue: "A template already draws this from the cluster's metrics: {{names}}. Open it from the Templates tab of Dashboards." })}
      {templates.map((x) => (
        <span key={x.id}>
          {' '}
          <LinkButton href={`/dashboards?tab=templates&template=${encodeURIComponent(x.id)}`} target="_blank" rel="noopener noreferrer" data-testid="dashboard-plan-template-link">
            {t('aiChat.plan.templateOpen', { title: x.title, defaultValue: 'Open {{title}}' })}
          </LinkButton>
        </span>
      ))}
    </p>
  )
}

// `cardless`: the screen takes the draft itself, so the verdict does not ask for the card to be approved.
export function DashboardPlanTable({ plan, cardless }: { plan: DashboardPlan; cardless?: boolean }) {
  const { t } = useTranslation()
  useAIContext(planLayer(plan), [plan])
  const name = plan.title || plan.name
  const changes = plan.panels.some((p) => p.change) || (plan.removed?.length ?? 0) > 0
  const held = plan.problems > 0
  return (
    <Box role="region" padding="sm" aria-label={t('aiChat.plan.label', { title: name, defaultValue: 'Dashboard plan: {{title}}' })} data-testid="dashboard-plan" data-plan-problems={plan.problems}
      className="not-prose mt-3 flex flex-col gap-2 text-xs text-fg-neutral">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-subsection-title text-fg-neutral">{t('aiChat.plan.title', 'Dashboard plan')}: {name}</h3>
        <span className="text-fg-neutral-muted">
          {t('aiChat.plan.cluster', 'cluster')} <code className="text-fg-neutral">{plan.cluster || '-'}</code>
          {plan.time.from && <span className="text-fg-neutral"> · {t('aiChat.plan.time', { from: plan.time.from, to: plan.time.to || 'now', defaultValue: '{{from}} to {{to}}' })}</span>}
        </span>
      </div>
      <p className={held ? 'text-fg-warning-contrast' : 'text-fg-neutral'} data-testid="dashboard-plan-verdict">
        {held
          ? t('aiChat.plan.held', { count: plan.problems, defaultValue: 'Not saved: the check found {{count}} problems, so no card was made. The AI is told what to fix.' })
          : plan.report
            ? t('aiChat.plan.convertedPassed', { count: plan.report.panels, defaultValue: 'Converted from Grafana: {{count}} panels. The queries were not run. Approve the card to import it.' })
            : cardless
              ? t('aiChat.plan.checkedOnly', { count: plan.panels.length, queries: plan.checked.ok ?? 0, defaultValue: 'Checked: {{count}} panels, {{queries}} queries ran as you.' })
              : t('aiChat.plan.passed', { count: plan.panels.length, queries: plan.checked.ok ?? 0, defaultValue: 'Checked: {{count}} panels, {{queries}} queries ran as you. Approve the card to save it.' })}
      </p>
      {plan.report && <ImportReportBlock report={plan.report} />}
      {plan.shortened.map((s) => (
        <p key={s.store} className="text-fg-neutral-muted" data-testid="dashboard-plan-shortened">
          {t('aiChat.plan.shortened', {
            store: STORE_NAMES[s.store] ?? s.store, read: spanText(s.read_seconds), time: spanText(s.time_seconds),
            defaultValue: "The check read the last {{read}} of the dashboard's {{time}} for its {{store}} queries, the longest it reads.",
          })}
        </p>
      ))}
      {plan.templates.length > 0 && <TemplatesNote templates={plan.templates} />}
      {plan.schema.length > 0 && (
        <div data-testid="dashboard-plan-schema">
          <h4 className="font-medium text-fg-neutral">{t('aiChat.plan.schema', 'Schema problems')}</h4>
          <ul className="mt-1 flex flex-col gap-0.5">
            {plan.schema.map((p, i) => (
              <li key={`${p.path}-${i}`} className="text-fg-critical [overflow-wrap:anywhere]"><code className="text-fg-neutral">{p.path || '/'}</code> {p.message}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.variables.length > 0 && (
        <div data-testid="dashboard-plan-variables">
          <h4 className="font-medium text-fg-neutral">{t('aiChat.plan.variables', 'Variables')}</h4>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
            {plan.variables.map((v) => (
              <li key={v.name} className="[overflow-wrap:anywhere]">
                <code className="text-fg-neutral">${v.name}</code> = {v.value || '-'} <span className="text-fg-neutral-muted">({v.kind})</span>
                {v.library && <span className="text-fg-neutral-muted" data-testid="dashboard-plan-variable-library"> · {t('aiChat.plan.libraryVariable', 'library variable')}</span>}
                {v.change && <span className="text-fg-neutral-muted"> · {t(`aiChat.plan.changes.${v.change}`, v.change)}</span>}
                {v.check && <VariableCheck variable={v} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.fields.length > 0 && (
        <div data-testid="dashboard-plan-fields">
          <h4 className="font-medium text-fg-neutral">{t('aiChat.plan.settings', 'Settings')}</h4>
          <ul className="mt-1 flex flex-col gap-0.5">
            {plan.fields.map((f) => <FieldRow key={f.field} field={f} />)}
          </ul>
          {plan.more_fields ? <p className="text-fg-neutral-muted">{t('aiChat.plan.moreFields', { count: plan.more_fields, defaultValue: '{{count}} more fields are not shown' })}</p> : null}
        </div>
      )}
      <div role="region" tabIndex={0} aria-label={t('aiChat.plan.panels', 'Panels and their queries')} data-testid="dashboard-plan-panels"
        className="max-h-80 overflow-auto rounded-md border border-stroke-neutral-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stroke-focus-ring">
        <Table size="dense" data-list-bounded className="border-collapse text-left">
          <caption className="sr-only">{t('aiChat.plan.caption', { title: name, defaultValue: 'The panels of {{title}}, each query and what the check found' })}</caption>
          <TableHead>
            <tr>
              <th scope="col" className="px-2 py-1 font-medium">{t('aiChat.plan.panel', 'Panel')}</th>
              <th scope="col" className="px-2 py-1 font-medium">{t('aiChat.plan.kind', 'Kind')}</th>
              <th scope="col" className="px-2 py-1 font-medium">{t('aiChat.plan.query', 'Query')}</th>
              <th scope="col" className="px-2 py-1 font-medium">{t('aiChat.plan.unit', 'Unit')}</th>
              <th scope="col" className="px-2 py-1 font-medium">{t('aiChat.plan.check', 'Check')}</th>
              {changes && <th scope="col" className="px-2 py-1 font-medium">{t('aiChat.plan.change', 'Change')}</th>}
            </tr>
          </TableHead>
          <tbody>
            {plan.panels.map((p) => {
              const rows: (PlanQuery | null)[] = p.queries.length > 0 ? p.queries : [null]
              return rows.map((q, i) => (
                <tr key={`${p.id}-${q?.refId ?? ''}-${i}`} className="border-t border-stroke-neutral-muted" data-panel={p.id}>
                  {i === 0 && (
                    <th scope="row" rowSpan={rows.length} className="px-2 py-1 align-top font-normal [overflow-wrap:anywhere]">
                      <span className="block font-medium text-fg-neutral">{p.title || p.id}</span>
                      <code className="text-fg-neutral-muted">{p.id}</code>
                      {p.problem && <span className="block text-fg-critical" data-testid="dashboard-plan-panel-problem">✗ {p.problem}</span>}
                      {p.tries ? <span className="block text-fg-warning-contrast">{t('aiChat.plan.tries', { count: p.tries, defaultValue: 'Failed {{count}} checks' })}</span> : null}
                    </th>
                  )}
                  {i === 0 && <td rowSpan={rows.length} className="px-2 py-1 align-top">{p.kind}</td>}
                  <td className="px-2 py-1 align-top">
                    {q
                      ? <><span className="text-fg-neutral-muted">{q.refId}{q.store && q.store !== 'prometheus' ? ` · ${q.store}` : ''}{q.source ? ` · ${q.source}` : ''} </span><code className="font-mono text-fg-neutral [overflow-wrap:anywhere]">{q.expr}</code></>
                      : <span className="text-fg-neutral-muted">{t('aiChat.plan.noQuery', 'No query')}</span>}
                  </td>
                  {i === 0 && <td rowSpan={rows.length} className="px-2 py-1 align-top">{p.unit || '-'}</td>}
                  {q ? <CheckCell query={q} unit={p.unit} /> : <td className="px-2 py-1 align-top text-fg-neutral-muted">-</td>}
                  {changes && i === 0 && <td rowSpan={rows.length} className="px-2 py-1 align-top">{p.change ? t(`aiChat.plan.changes.${p.change}`, p.change) : '-'}</td>}
                </tr>
              ))
            })}
          </tbody>
        </Table>
      </div>
      <DashboardPlanNotes plan={plan} />
      {plan.removed && plan.removed.length > 0 && (
        <p data-testid="dashboard-plan-removed">
          <span className="font-medium text-fg-neutral">{t('aiChat.plan.removed', 'Removed panels')}:</span>{' '}
          {plan.removed.map((r) => r.title || r.id).join(', ')}
        </p>
      )}
      {plan.hidden_gone && plan.hidden_gone.length > 0 && (
        <p className="text-fg-warning-contrast [overflow-wrap:anywhere]" data-testid="dashboard-plan-hidden-gone">
          {t('aiChat.plan.hiddenGone', { panels: namesLine(t, plan.hidden_gone), defaultValue: 'Values the AI was given only hidden drop out of these panels: {{panels}}' })}
        </p>
      )}
      {plan.more_panels ? <p className="text-fg-neutral-muted">{t('aiChat.plan.morePanels', { count: plan.more_panels, defaultValue: '{{count}} more panels are not shown' })}</p> : null}
    </Box>
  )
}

/** The plans of the calls the check kept from a card, under the answer (a card shows its own). */
export function ChatDashboardPlans({ toolCalls }: { toolCalls?: unknown[] }) {
  const plans = heldPlans(toolCalls)
  if (plans.length === 0) return null
  return (
    <div data-testid="chat-dashboard-plans">
      {plans.map(({ key, plan }) => <DashboardPlanTable key={key} plan={plan} />)}
    </div>
  )
}
