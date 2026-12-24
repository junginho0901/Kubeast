// A chat graph's query as a panel of the dashboards' model: a timeseries of the PromQL the tool ran, in the unit the
// graph was drawn in. Nothing of the points the chat drew goes into it: the panel reads its own answer.

import type { ChatChartQuery } from '@/utils/chatChart'
import type { Panel } from '../model'
import { panelOf } from '../explore/explorePanel'

// The panels a chat graph saves are named chat-1, chat-2, … in their dashboard.
export const CHAT_PANEL_PREFIX = 'chat'

// The chat graph's units (ai-service charts.py CHART_UNITS) as Grafana writes them; none for a graph without one.
export const GRAFANA_UNITS: Record<ChatChartQuery['unit'], string | undefined> = {
  '': undefined,
  bytes: 'bytes',
  percent: 'percent',
  cores: 'short',
  seconds: 's',
  count: 'short',
  rate: 'suffix:/s',
}

/** The panel of a chat read's query: one query A of its store, drawn as a timeseries (a graph) or as the kind the read was (table, logs), in the graph's unit. */
export function chatPanelOf(q: ChatChartQuery): Panel {
  const panel = panelOf({ store: q.store, expr: q.expr, kind: q.kind ?? 'timeseries' }, '')
  const unit = GRAFANA_UNITS[q.unit]
  return unit ? { ...panel, fieldDefaults: { unit } } : panel
}

/** The title the window offers for the panel: the graph's, else the start of its query. */
export function chatPanelTitle(q: ChatChartQuery): string {
  const title = q.title.trim()
  if (title) return title.slice(0, 100)
  return q.expr.length > 60 ? `${q.expr.slice(0, 59)}…` : q.expr
}
