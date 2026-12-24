import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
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
import { fromTemplate, missingMetrics, shownTemplates, stateOf, templateIdsOf, templatesApi, usable, usedTemplateIds, type Template, type TemplateState } from './templates'

// How many missing metric names a card lists before "and N more".
const MISSING_SHOWN = 3

const BADGE: Record<TemplateState, string> = {
  have: 'text-notice-text-succeeded',
  none: 'text-notice-text-failed',
  inUse: 'text-primary-400',
  unknown: 'text-slate-400',
}

// The templates Kubeast ships, each with what this cluster has of the data it draws: "has data" (every metric its panels
// read is there), "no data" (some are missing: listed, and the template cannot be used) or "in use" (a dashboard of yours
// was made from it), told from one read of the cluster's metric names when the tab opens (kept for five minutes), not
// from running the panels. A template becomes a private dashboard the person then edits and saves as their own.
export default function TemplatesTab() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { currentCluster: cluster } = useCluster()
  const [params] = useSearchParams()
  const wanted = params.get('template')
  // the install has no Prometheus: nothing here could draw, so no card and no read of names
  const noPrometheus = useObsSources(undefined, { metrics: false }).metrics.state === 'off'
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const mayWrite = useMemo(() => changesSomewhere(me.data), [me.data])
  const list = useQuery({ queryKey: ['dashboards', 'templates'], queryFn: ({ signal }) => templatesApi.list(signal), retry: false, staleTime: 600_000 })
  const names = useQuery({
    queryKey: ['dashboards', 'templates', 'names', cluster],
    queryFn: ({ signal }) => queryApi.labels(cluster, { label: '__name__' }, signal),
    enabled: !!cluster && list.isSuccess && !noPrometheus,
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
    if (out.kind === 'saved') navigate(`/dashboards/${encodeURIComponent(out.envelope.dashboard.metadata.id ?? '')}`)
    else setFailed({ id: tpl.id, reason: out.kind === 'invalid' ? out.problems.map((p) => `${p.path} ${p.message}`).join('; ') : out.reason })
  }

  const stateFor = (tpl: Template) => stateOf(tpl, have, used, names.data?.truncated === true)
  // what the tab says, as it says it: the templates could not be read, the install has no Prometheus, or each card's state
  const cards = list.data ? shownTemplates(list.data.items ?? [], stateFor).map((tpl) => ({ id: tpl.id, title: tpl.title, state: stateFor(tpl) })) : []
  const told = list.error
    ? { source: 'TemplatesTab', part: true, summary: `dashboard templates: could not be read (${errorText(list.error)})`, data: { tab: 'templates', ...failureFields('', list.error) } }
    : noPrometheus && list.isSuccess
    ? { source: 'TemplatesTab', part: true, summary: 'dashboard templates: this install has no Prometheus to draw them from', data: { tab: 'templates', state: 'no_prometheus' } }
    : list.isSuccess
    ? { source: 'TemplatesTab', part: true, summary: `dashboard templates: ${cards.length}${cluster ? ` for cluster ${cluster}` : ''}`, data: { tab: 'templates', cluster: cluster || undefined, templates: cards } }
    : null
  useAIContext(told, [list.error, noPrometheus, list.isSuccess, cluster, JSON.stringify(cards)])

  if (list.isLoading) return <p className="text-sm text-notice-text-waiting" data-testid="templates-loading">{t('dashboards.templates.loading')}</p>
  if (list.error) return <p className="text-sm text-notice-text-failed" data-testid="templates-failed">{t('dashboards.templates.failed', { reason: errorText(list.error) })}</p>

  if (noPrometheus) return <p className="text-sm text-slate-400" data-testid="templates-no-prometheus">{t('dashboards.templates.noPrometheus')}</p>

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto" data-testid="templates-tab">
      <p className="text-sm text-slate-400">{cluster ? t('dashboards.templates.intro', { cluster }) : t('dashboards.templates.noCluster')}</p>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shownTemplates(list.data?.items ?? [], stateFor).map((tpl) => {
          const state = stateFor(tpl)
          const missing = have ? missingMetrics(tpl, have) : []
          const mineHere = (mine.data?.items ?? []).filter((d) => templateIdsOf(d.tags).includes(tpl.id))
          return (
            <li key={tpl.id} className={`flex flex-col gap-2 rounded-xl border bg-slate-800 p-4 ${wanted === tpl.id ? 'border-primary-500 ring-1 ring-primary-500' : 'border-slate-700'}`} aria-current={wanted === tpl.id ? 'true' : undefined} data-testid="template-card" data-template={tpl.id} data-state={state}>
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-base font-medium text-ink">{tpl.title}</h2>
                <span className={`shrink-0 text-xs font-medium ${BADGE[state]}`} data-testid="template-state">{t(`dashboards.templates.state.${state}`)}</span>
              </div>
              <p className="text-sm text-slate-300">{tpl.description}</p>
              <p className="text-xs text-slate-400">{t('dashboards.templates.panels', { count: tpl.panels })}</p>
              {state === 'none' && (
                <p className="text-xs text-slate-400" data-testid="template-missing">
                  {t('dashboards.templates.missing', { names: missing.slice(0, MISSING_SHOWN).join(', ') })}
                  {missing.length > MISSING_SHOWN ? ` ${t('dashboards.templates.moreMissing', { count: missing.length - MISSING_SHOWN })}` : ''}
                </p>
              )}
              {mineHere.length > 0 && (
                <p className="text-xs text-slate-400" data-testid="template-mine">
                  {t('dashboards.templates.madeFrom')}{' '}
                  {mineHere.slice(0, 3).map((d, i) => (
                    <span key={d.id}>{i > 0 ? ', ' : ''}<Link to={`/dashboards/${encodeURIComponent(d.id)}`} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400">{d.title}</Link></span>
                  ))}
                </p>
              )}
              {failed?.id === tpl.id && <p role="alert" className="text-xs text-notice-text-failed" data-testid="template-failed">{t('dashboards.templates.useFailed', { reason: failed.reason })}</p>}
              {mayWrite && (
                <div className="mt-auto pt-1">
                  <button
                    type="button"
                    className="btn-row"
                    disabled={!usable(state) || making !== null}
                    onClick={() => void use(tpl)}
                    aria-label={t('dashboards.templates.useNamed', { title: tpl.title })}
                    data-testid="template-use"
                  >
                    {making === tpl.id ? t('dashboards.templates.making') : t('dashboards.templates.use')}
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
