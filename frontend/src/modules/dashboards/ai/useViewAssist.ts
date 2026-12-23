import { useCallback, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { useAIState } from '@/hooks/usePrometheusQuery'
import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { hasPermission, parsePermissions } from '@/utils/permissions'
import { uiLang } from '@/utils/uiLang'
import { changesOn } from '../access'
import { panelForm } from '../edit/draft'
import type { Panel } from '../model'
import type { PanelContext } from '../queries'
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

export function useViewAssistAccess(cluster: string, scopeCluster: string): ViewAssistAccess {
  const ai = useAIState()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const matrix = parsePermissions(me.data?.permissions_matrix)
  const explain = ai === 'on' && !!cluster && hasPermission(matrix, TOOL_PERMISSION, cluster) && hasPermission(matrix, READ_PERMISSION, cluster)
  return { explain, fix: explain && changesOn(me.data, scopeCluster) }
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
}

/** The request body of an explanation: the panel's names and queries (variables written in), never a value. */
export function explainBody(i: ExplainInput) {
  const form = panelForm(i.panel)
  const start = Math.floor(i.ctx.fromMs / 1000)
  const end = Math.floor(i.ctx.toMs / 1000)
  const queries = resolveQueries(i.panel, i.ctx, form.queries)
  const said = explainedUnits({ ...i.panel, queries: form.queries }, queries, i.title, form.unit)
  return requestBody({
    task: 'explain_panel', text: i.question ?? '', answers: {}, metrics: [], labels: [], dashboardId: i.dashboardId, tries: 0, lang: uiLang(), time: i.time,
    window: end > start ? { start, end, step: Math.max(10, Math.ceil((end - start) / 300)) } : null,
    panel: {
      kind: form.kind, title: said.title, unit: said.unit, queries,
      thresholds: form.thresholds ? form.steps : [], suggested: [], error: '', empty: false, options: form.options,
    },
  })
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
      setEstimate(estimateInputTokens(body))
      const { data } = await client.post<AssistAnswer>('/ai/screen-assist', body, { headers: { 'X-Cluster-Name': cur.cluster }, timeout: 90_000 })
      setExplanation(data.say)
      setReadSummary(data.summary)
      setEvidence(data.evidence)
      setUsage(data.usage)
      setModel(data.model ?? '')
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, explanation, readSummary, evidence, model, usage, estimate, failure, run }
}
