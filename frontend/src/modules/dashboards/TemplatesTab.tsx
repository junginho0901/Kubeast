import { useMemo, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useObsSources } from '@/hooks/useObsSources'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import './strings'
import { dashboardsApi, queryApi, readList } from './api'
import { changesSomewhere } from './access'
import { saveDashboard } from './writes'
import { errorText } from './variableState'
import { fromTemplate, missingMetrics, missingOptional, namesSelector, shownTemplates, stateOf, templateIdsOf, templatesApi, usable, usedTemplateIds, type Template, type TemplateState } from './templates'

// How many missing metric names a card lists before "and N more".
const MISSING_SHOWN = 3

const BADGE: Record<TemplateState, 'positive' | 'critical' | 'neutral'> = {
  have: 'positive',
  none: 'critical',
  inUse: 'neutral',
  unknown: 'neutral',
}

// The templates Kubeast ships, each with what this cluster has of the data it draws: "has data" (every metric its panels
// read is there), "no data" (some are missing: listed, and the template cannot be used) or "in use" (a dashboard of yours
// was made from it), told from one read of the cluster's metric names (those the templates read) when the tab opens
// (kept for five minutes), not from running the panels. An optional metric that was not found is named on the card and
// blocks nothing. A template becomes a private dashboard the person then edits and saves as their own.
export default function TemplatesTab() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { currentCluster: cluster } = useCluster()
  const [params] = useSearchParams()
  const wanted = params.get('template')
  // the install has no Prometheus: nothing here could draw, so no card and no read of names
  const noPrometheus = useObsSources(undefined, { metrics: false }).metrics.state === 'off'
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const mayWrite = useMemo(() => changesSomewhere(me.data), [me.data])
  const list = useQuery({ queryKey: ['dashboards', 'templates'], queryFn: ({ signal }) => templatesApi.list(signal), retry: false, staleTime: 600_000 })
  const selector = useMemo(() => namesSelector(list.data?.items ?? []), [list.data])
  const names = useQuery({
    queryKey: ['dashboards', 'templates', 'names', cluster],
    queryFn: ({ signal }) => queryApi.labels(cluster, { label: '__name__', selector }, signal),
    enabled: !!cluster && !!selector && !noPrometheus,
    retry: false,
    staleTime: 300_000,
  })
  // the same read as the dashboards list's first tab, so the two share one answer
  const mine = useQuery({ queryKey: ['dashboards', 'list', '', []], queryFn: ({ signal }) => readList({ q: undefined, tag: [] }, signal), retry: false, staleTime: 15_000 })
  const have = useMemo(() => (names.data?.available && names.data.values ? new Set(names.data.values) : names.data && !names.data.available ? new Set<string>() : null), [names.data])
  const used = useMemo(() => usedTemplateIds(mine.data?.items ?? []), [mine.data])
  const taken = useMemo(() => new Set((mine.data?.items ?? []).map((d) => d.name)), [mine.data])
  const [making, setMaking] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ id: string; reason: string } | null>(null)

  const use = async (tpl: Template) => {
    setMaking(tpl.id)
    setFailed(null)
    const out = await saveDashboard(dashboardsApi, { dashboard: fromTemplate(tpl, taken), visibility: 'private', message: t('dashboards.templates.note', { title: tpl.title }) })
    setMaking(null)
    if (out.kind === 'saved') {
      // back here at once, the card says it is in use and a second one takes a free name
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'list'] })
      navigate(`/dashboards/${encodeURIComponent(out.envelope.dashboard.metadata.id ?? '')}`)
    } else setFailed({ id: tpl.id, reason: out.kind === 'invalid' ? out.problems.map((p) => `${p.path} ${p.message}`).join('; ') : out.reason })
  }

  const stateFor = (tpl: Template) => stateOf(tpl, have, used, names.data?.truncated === true)
  // by its data alone: a template in use still says which variant of its group the cluster has
  const dataFor = (tpl: Template) => stateOf(tpl, have, new Set(), names.data?.truncated === true)
  const shown = shownTemplates(list.data?.items ?? [], stateFor, dataFor)
  // without the dashboards no card can say it is in use, so the tab says that they were not read
  const mineUnread = !mine.data && mine.error ? mine.error : null
  // a list the store cut says nothing of a name that is not in it
  const notSeen = (tpl: Template) => (have && names.data?.truncated !== true && dataFor(tpl) !== 'none' ? missingOptional(tpl, have) : [])
  const listed = (values: string[]) => `${values.slice(0, MISSING_SHOWN).join(', ')}${values.length > MISSING_SHOWN ? ` ${t('dashboards.templates.moreMissing', { count: values.length - MISSING_SHOWN })}` : ''}`
  // what the tab says, as it says it: the templates could not be read, the install has no Prometheus, or each card's state
  const cards = list.data ? shown.map((tpl) => ({ id: tpl.id, title: tpl.title, state: stateFor(tpl), ...(stateFor(tpl) === 'inUse' && dataFor(tpl) === 'none' ? { data: 'none' } : {}), ...(notSeen(tpl).length ? { notSeen: notSeen(tpl) } : {}) })) : []
  const told = list.error
    ? { source: 'TemplatesTab', part: true, summary: `dashboard templates: could not be read (${errorText(list.error)})`, data: { tab: 'templates', ...failureFields('', list.error) } }
    : noPrometheus && list.isSuccess
    ? { source: 'TemplatesTab', part: true, summary: 'dashboard templates: this install has no Prometheus to draw them from', data: { tab: 'templates', state: 'no_prometheus' } }
    : list.isSuccess
    ? { source: 'TemplatesTab', part: true, summary: `dashboard templates: ${cards.length}${cluster ? ` for cluster ${cluster}` : ''}`, data: { tab: 'templates', cluster: cluster || undefined, templates: cards, ...(mineUnread ? { dashboards_unread: true } : {}) } }
    : null
  useAIContext(told, [list.error, noPrometheus, list.isSuccess, cluster, JSON.stringify(cards), !!mineUnread])

  if (list.isLoading) return <LoadingSection label={t('dashboards.templates.loading')} testId="templates-loading" />
  if (list.error) return <ResultSection tone="critical" title={t('dashboards.templates.failed', { reason: errorText(list.error) })} action={<ActionButton size="small" onClick={() => void list.refetch()}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>} data-testid="templates-failed" />

  if (noPrometheus) return <ResultSection size="small" title={t('dashboards.templates.noPrometheus')} data-testid="templates-no-prometheus" />

  return (
    <div className="page-scrolls flex min-h-0 flex-1 flex-col gap-3 overflow-auto" data-testid="templates-tab">
      <p className="text-sm text-fg-neutral-muted">{cluster ? t('dashboards.templates.intro', { cluster }) : t('dashboards.templates.noCluster')}</p>
      {!!mineUnread && <p className="text-xs text-fg-neutral-muted" data-testid="templates-mine-unread">{t('dashboards.templates.mineUnread', { reason: errorText(mineUnread) })}</p>}
      <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {shown.map((tpl) => {
          const state = stateFor(tpl)
          const missing = have ? missingMetrics(tpl, have) : []
          const absent = notSeen(tpl)
          const mineHere = (mine.data?.items ?? []).filter((d) => templateIdsOf(d.tags).includes(tpl.id))
          return (
            <Card as="li" key={tpl.id} className={`flex flex-col gap-2 ${wanted === tpl.id ? 'ring-2 ring-stroke-brand-solid' : ''}`} aria-current={wanted === tpl.id ? 'true' : undefined} data-testid="template-card" data-template={tpl.id} data-state={state}>
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-card-title text-fg-neutral">{tpl.title}</h2>
                <Badge tone={BADGE[state]} className="shrink-0" data-testid="template-state">{t(`dashboards.templates.state.${state}`)}</Badge>
              </div>
              <p className="text-sm text-fg-neutral-muted">{tpl.description}</p>
              <p className="text-xs text-fg-neutral-muted">{t('dashboards.templates.panels', { count: tpl.panels })}</p>
              {dataFor(tpl) === 'none' && (
                <p className="text-xs text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="template-missing">
                  {t('dashboards.templates.missing', { names: listed(missing) })}
                </p>
              )}
              {absent.length > 0 && (
                <p className="text-xs text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="template-not-seen">{t('dashboards.templates.notSeen', { names: listed(absent) })}</p>
              )}
              {mineHere.length > 0 && (
                <p className="text-xs text-fg-neutral-muted" data-testid="template-mine">
                  {t('dashboards.templates.madeFrom')}{' '}
                  {mineHere.slice(0, 3).map((d, i) => (
                    <span key={d.id}>{i > 0 ? ', ' : ''}<LinkButton to={`/dashboards/${encodeURIComponent(d.id)}`}>{d.title}</LinkButton></span>
                  ))}
                </p>
              )}
              {failed?.id === tpl.id && <p role="alert" className="text-xs text-fg-critical" data-testid="template-failed">{t('dashboards.templates.useFailed', { reason: failed.reason })}</p>}
              {mayWrite && (
                <div className="mt-auto pt-1">
                  <ActionButton
                    size="xsmall"
                    loading={making === tpl.id}
                    disabled={!usable(state) || making !== null}
                    onClick={() => void use(tpl)}
                    aria-label={t('dashboards.templates.useNamed', { title: tpl.title })}
                    data-testid="template-use"
                  >
                    {t('dashboards.templates.use')}
                  </ActionButton>
                </div>
              )}
            </Card>
          )
        })}
      </ul>
    </div>
  )
}
