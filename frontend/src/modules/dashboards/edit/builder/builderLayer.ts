// What the builder tells the floating chat (useAIContext), as one object for the editor's layer to carry: the mode, the
// metric and its kind, the label filters, the operations in order and the query they make; for a query the builder
// cannot hold, why. The state is the person's choices and the query's own text, never a series, a value read from the
// store or a list of names offered. The editor's layer adds it as `builder`, and a chat action that fills the builder
// sends the same shape back.

import { analyze, render, type UnsupportedCode } from './promql'
import { metricKind, warnings, type MetricKind } from './hints'
import { specOf, type BuilderState, type Operation } from './model'

export type BuilderMode = 'builder' | 'code'

export interface BuilderLayer {
  mode: BuilderMode
  query: string
  // present while the builder holds the query
  metric?: string
  metric_kind?: MetricKind
  labels?: { label: string; op: string; value: string }[]
  operations?: { id: string; params: string[]; by?: string[]; without?: boolean; query?: BuilderLayer }[]
  warnings?: string[]
  // present while it cannot: the reason's code and the word it is about
  unsupported?: { code: UnsupportedCode; detail?: string }
}

function operationLayer(op: Operation, kind: MetricKind): NonNullable<BuilderLayer['operations']>[number] {
  const spec = specOf(op.id)
  const out: NonNullable<BuilderLayer['operations']>[number] = { id: op.id, params: op.params }
  if (op.labels && op.labels.length) out.by = op.labels
  if (op.without) out.without = true
  if (spec?.kind === 'query' && op.nested) out.query = stateLayer(op.nested, 'builder', kind)
  return out
}

function stateLayer(state: BuilderState, mode: BuilderMode, kind: MetricKind): BuilderLayer {
  const layer: BuilderLayer = {
    mode,
    query: render(state),
    metric: state.metric,
    metric_kind: kind,
    labels: state.labels.filter((l) => l.label).map((l) => ({ label: l.label, op: l.op, value: l.value })),
    operations: state.operations.map((o) => operationLayer(o, kind)),
  }
  const w = warnings(state, kind)
  if (w.length) layer.warnings = w.map((x) => x.code)
  return layer
}

/** The layer of a query as the editor holds it: its text, the mode it is shown in and, for the builder, the type the store keeps for its metric. */
export function builderLayer(text: string, mode: BuilderMode, metricType?: string): BuilderLayer {
  const a = analyze(text)
  if (!a.ok) return { mode: 'code', query: text, unsupported: { code: a.reason.code, ...(a.reason.detail ? { detail: a.reason.detail } : {}) } }
  if (mode === 'code') return { mode, query: text }
  return stateLayer(a.state, mode, metricKind(a.state.metric, metricType))
}

/** The query a chat action's builder state makes, or null for a state with no metric. */
export function queryOfLayer(layer: Pick<BuilderLayer, 'metric' | 'labels' | 'operations'>): string | null {
  if (!layer.metric) return null
  const state: BuilderState = {
    metric: layer.metric,
    labels: (layer.labels ?? []).map((l) => ({ label: l.label, op: l.op as BuilderState['labels'][number]['op'], value: l.value })),
    operations: (layer.operations ?? []).map(operationOfLayer),
  }
  return render(state)
}

function operationOfLayer(o: NonNullable<BuilderLayer['operations']>[number]): Operation {
  const op: Operation = { id: o.id, params: o.params }
  if (o.by) op.labels = o.by
  if (o.without) op.without = true
  if (o.query?.metric) op.nested = { metric: o.query.metric, labels: (o.query.labels ?? []).map((l) => ({ label: l.label, op: l.op as BuilderState['labels'][number]['op'], value: l.value })), operations: (o.query.operations ?? []).map(operationOfLayer) }
  return op
}
