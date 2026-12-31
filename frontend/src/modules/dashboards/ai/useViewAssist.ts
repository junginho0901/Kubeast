import { drawnOf, factsOf, type StoreFact } from './facts'
import { postAssist } from './postAssist'
import { useCallback, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { useAIState } from '@/hooks/usePrometheusQuery'
import { api } from '@/services/api'
import { hasPermission, parsePermissions } from '@/utils/permissions'
import { uiLang } from '@/utils/uiLang'
import { changesDashboard, type EditFacts } from '../access'
import { panelForm } from '../edit/draft'
import type { Panel } from '../model'
import type { PanelShown } from '../panelState'
import { readsNoQueries } from '../panels/listKinds'
import { panelRequests, type PanelContext } from '../queries'
import { requestBody, type AssistAnswer, type ReadSummary } from './assist'
import { explainedUnits } from './analysis/units'
import { resolveQueries } from './resolveQueries'
import { estimateInputTokens } from './tokens'
import { READ_PERMISSION, TOOL_PERMISSION } from './useAssist'

// The AI help on the dashboard's view (not the editor): what a panel's menu and its error block may offer, and the one
// request "Explain this panel" makes. Nothing here asks on its own: the explanation is one request, made when the person
// opens it, and "Fix with AI" only opens the panel editor, whose own help makes the request.

export interface ViewAssistAccess {
  // "Explain this panel" is offered: ai on, the assist grant and the dashboard read held
  explain: boolean
  // "Fix with AI" is offered too: the write grant on the dashboard as well (the fix goes into the editor's draft)
  fix: boolean
}

export function useViewAssistAccess(cluster: string, scopeCluster: string, dashboard?: EditFacts): ViewAssistAccess {
  const ai = useAIState()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const matrix = parsePermissions(me.data?.permissions_matrix)
  const explain = ai === 'on' && !!cluster && hasPermission(matrix, TOOL_PERMISSION, cluster) && hasPermission(matrix, READ_PERMISSION, cluster)
  return { explain, fix: explain && changesDashboard(me.data, dashboard, scopeCluster) }
}

export interface ExplainInput {
  cluster: string
  dashboardId: string
  panel: Panel
  // the panel's title as the view writes it (variables in)
  title: string
  // what the panel is read with on the view: its range, variables and cluster
  ctx: Omit<PanelContext, 'widthPx'>
  time: { from: string; to: string }
  // the person's words with the request (an author's question chip they pressed)
  question?: string
  // what the panel drew of lines and traces; without it the screen does not know, and asks
  shown?: Pick<PanelShown, 'series' | 'log_lines' | 'traces' | 'spans'>
  // the zone the view draws times in, and the kinds of the stores connected
  timeZone?: string
  stores?: StoreFact[]
}

/** The request body of an explanation: the panel's names and queries (variables written in), never a value. */
export function explainBody(i: ExplainInput) {
  const form = panelForm(i.panel)
  const start = Math.floor(i.ctx.fromMs / 1000)
  const end = Math.floor(i.ctx.toMs / 1000)
  const queries = resolveQueries(i.panel, i.ctx, form.queries)
  const said = explainedUnits({ ...i.panel, queries: form.queries }, queries, i.title, form.unit)
  // the counts the panel drew, never a line: what a server that reads no log line or trace list knows of them
  return { facts: factsOf({ timeZone: i.timeZone ?? '', stores: i.stores, drawn: drawnOf(i.shown) }), ...requestBody({
    task: 'explain_panel', text: i.question ?? '', answers: {}, metrics: [], labels: [], dashboardId: i.dashboardId, tries: 0, lang: uiLang(), time: i.time,
    window: end > start ? { start, end, step: Math.max(10, Math.ceil((end - start) / 300)) } : null,
    panel: {
      kind: form.kind, title: said.title, unit: said.unit, queries,
      thresholds: form.thresholds ? form.steps : [], suggested: [], error: '', empty: false, options: form.options,
    },
  }) }
}

/**
 * Why an explanation is not asked: the panel has queries, the server would read none of them (no metric query, no query
 * that counts logs or traces) and the panel drew nothing. The letters of its queries, or null where it is asked: also for a
 * kind with no query (a list, a text, a fixed picture), which draws something without one.
 */
export function nothingToExplain(i: ExplainInput, body = explainBody(i)): string[] | null {
  if (body.panel.queries.some((q) => (q.store || 'prometheus') === 'prometheus' && !q.hidden && q.expr.trim())) return null
  if (readsNoQueries(i.panel.kind) || !i.panel.queries?.length) return null
  // a screen that was not told a log or trace store takes it for the default one, and skips a query of the other: not known to be unread
  const sent = panelRequests(i.panel, { ...i.ctx, widthPx: 600 }).filter((r) => r.kind !== 'skipped' || (!i.shown && (r.reason === 'logStore' || r.reason === 'traceStore')))
  if (sent.some((r) => r.kind === 'logMetric' || r.kind === 'traceMetric')) return null
  const s = i.shown
  if (s ? [s.series, s.log_lines, s.traces, s.spans].some((n) => !!n) : sent.length > 0) return null
  return (i.panel.queries ?? []).filter((q) => !q.hide).map((q) => q.refId)
}

export interface ViewExplain {
  busy: boolean
  explanation: string
  readSummary: ReadSummary | undefined
  // where the numbers were read (links the server made), the model and the provider's tokens, and the count made before the request
  evidence: AssistAnswer['evidence']
  model: string
  usage: AssistAnswer['usage']
  estimate: number | null
  failure: string
  // the answer ended at the model's length limit, or could not be read at all
  cut: boolean
  unreadable: boolean
  // nothing was read or drawn, so the model was not asked: the queries' letters
  notAsked: string[] | null
  // the server read nothing of the panel and asked no model: its summary says why
  serverNotRead: boolean
  // asks once; a second call while one runs or after it is ignored
  run: () => Promise<void>
}

const detailOf = (err: unknown): string => {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || 'failed'
}

export function useViewExplain(input: ExplainInput): ViewExplain {
  const [busy, setBusy] = useState(false)
  const [explanation, setExplanation] = useState('')
  const [readSummary, setReadSummary] = useState<ReadSummary | undefined>(undefined)
  const [evidence, setEvidence] = useState<AssistAnswer['evidence']>(undefined)
  const [model, setModel] = useState('')
  const [usage, setUsage] = useState<AssistAnswer['usage']>(undefined)
  const [estimate, setEstimate] = useState<number | null>(null)
  const [failure, setFailure] = useState('')
  const [cut, setCut] = useState(false)
  const [unreadable, setUnreadable] = useState(false)
  const [notAsked, setNotAsked] = useState<string[] | null>(null)
  const [serverNotRead, setServerNotRead] = useState(false)
  const started = useRef(false)
  const latest = useRef(input)
  latest.current = input
  const run = useCallback(async () => {
    if (started.current) return
    started.current = true
    setBusy(true)
    try {
      const cur = latest.current
      const body = explainBody(cur)
      const nothing = nothingToExplain(cur, body)
      if (nothing) { setNotAsked(nothing); return }
      setEstimate(estimateInputTokens(body))
      const data = await postAssist(body, { cluster: cur.cluster })
      if (!data || typeof data.say !== 'string') { setUnreadable(true); return }
      // no text, no model named and nothing read: the server asked none, which is not an answer that could not be read
      if (!data.invalid && !data.say && !data.model && data.summary && !data.summary.queries?.length) {
        setEstimate(null)
        setReadSummary(data.summary)
        setServerNotRead(true)
        return
      }
      setUsage(data.usage)
      setModel(data.model ?? '')
      // a server before `cut` answers a cut reply as invalid, or with no text: neither is an empty window
      if (data.invalid || !data.say) { setUnreadable(true); return }
      setCut(data.cut === true)
      setExplanation(data.say)
      setReadSummary(data.summary)
      setEvidence(data.evidence)
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, explanation, readSummary, evidence, model, usage, estimate, failure, cut, unreadable, notAsked, serverNotRead, run }
}
