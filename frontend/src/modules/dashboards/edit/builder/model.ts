// The query builder's state and the operations it knows: a metric, label filters, and a chain of operations applied one
// after the other (rate, then sum by, then * 100). The state is what the builder draws; promql.ts writes it as PromQL
// and reads PromQL back into it, so the builder and the code box hold one query.

export type MatchOp = '=' | '!=' | '=~' | '!~'
export const MATCH_OPS: readonly MatchOp[] = ['=', '!=', '=~', '!~']

export interface LabelFilter {
  label: string
  op: MatchOp
  value: string
}

/** How two vectors pair up across a binary operator: `on (labels)` or `ignoring (labels)`, and for many-to-one `group_left`/`group_right` with the labels taken from the other side. */
export interface Matching {
  mode: 'on' | 'ignoring'
  labels: string[]
  group?: 'left' | 'right'
  extra?: string[]
}

export interface Operation {
  id: string
  // the operation's values as text, in the order OPERATIONS names them (a range, a number, an operator)
  params: string[]
  // an aggregation's grouping labels, with `without` for the labels left out instead of kept
  labels?: string[]
  without?: boolean
  // id 'query': the query on the other side of the operator in params[0]
  nested?: BuilderState
  // id 'query': how the two sides' series are paired (the default pairs equal label sets)
  matching?: Matching
}

export interface BuilderState {
  metric: string
  labels: LabelFilter[]
  // `offset 1h` of the selector
  offset?: string
  operations: Operation[]
}

export type OperationKind = 'range' | 'aggregation' | 'function' | 'quantile' | 'scalar' | 'query'
export type OperationGroup = 'range' | 'aggregate' | 'function' | 'binary'

export interface ParamSpec {
  name: string
  type: 'range' | 'number' | 'operator'
  // the value a new operation starts with
  default: string
}

export interface OperationSpec {
  id: string
  kind: OperationKind
  group: OperationGroup
  params: ParamSpec[]
  // an aggregation that takes a number before the expression (topk(5, …), quantile(0.9, …))
  grouped?: boolean
}

const range = (): ParamSpec => ({ name: 'range', type: 'range', default: '$__rate_interval' })
const number = (name: string, def: string): ParamSpec => ({ name, type: 'number', default: def })

const RANGE_IDS = [
  'rate', 'irate', 'increase', 'delta', 'idelta', 'deriv', 'resets', 'changes',
  'avg_over_time', 'min_over_time', 'max_over_time', 'sum_over_time', 'count_over_time', 'stddev_over_time',
  'stdvar_over_time', 'last_over_time', 'present_over_time', 'absent_over_time',
]
const AGGREGATION_IDS = ['sum', 'avg', 'min', 'max', 'count', 'group', 'stddev', 'stdvar']
const PLAIN_FUNCTION_IDS = ['abs', 'absent', 'ceil', 'floor', 'sqrt', 'exp', 'ln', 'log2', 'log10', 'sgn', 'timestamp', 'sort', 'sort_desc']

export const SCALAR_OPERATORS = ['+', '-', '*', '/', '%', '^', '>', '<', '>=', '<=', '==', '!='] as const
export const VECTOR_OPERATORS = SCALAR_OPERATORS

export const OPERATIONS: OperationSpec[] = [
  ...RANGE_IDS.map((id): OperationSpec => ({ id, kind: 'range', group: 'range', params: [range()] })),
  { id: 'quantile_over_time', kind: 'range', group: 'range', params: [range(), number('quantile', '0.95')] },
  { id: 'predict_linear', kind: 'range', group: 'range', params: [range(), number('seconds', '3600')] },
  ...AGGREGATION_IDS.map((id): OperationSpec => ({ id, kind: 'aggregation', group: 'aggregate', params: [] })),
  { id: 'topk', kind: 'quantile', group: 'aggregate', grouped: true, params: [number('count', '5')] },
  { id: 'bottomk', kind: 'quantile', group: 'aggregate', grouped: true, params: [number('count', '5')] },
  { id: 'quantile', kind: 'quantile', group: 'aggregate', grouped: true, params: [number('quantile', '0.95')] },
  { id: 'histogram_quantile', kind: 'quantile', group: 'function', params: [number('quantile', '0.95')] },
  ...PLAIN_FUNCTION_IDS.map((id): OperationSpec => ({ id, kind: 'function', group: 'function', params: [] })),
  { id: 'round', kind: 'function', group: 'function', params: [number('toNearest', '1')] },
  { id: 'clamp', kind: 'function', group: 'function', params: [number('min', '0'), number('max', '1')] },
  { id: 'clamp_min', kind: 'function', group: 'function', params: [number('min', '0')] },
  { id: 'clamp_max', kind: 'function', group: 'function', params: [number('max', '1')] },
  { id: 'scalar', kind: 'scalar', group: 'binary', params: [{ name: 'operator', type: 'operator', default: '*' }, number('value', '100')] },
  { id: 'query', kind: 'query', group: 'binary', params: [{ name: 'operator', type: 'operator', default: '/' }] },
]

const BY_ID = new Map(OPERATIONS.map((o) => [o.id, o]))

export function specOf(id: string): OperationSpec | undefined {
  return BY_ID.get(id)
}

// the functions whose optional extra number the query may leave out (round(x) and round(x, 5))
export const OPTIONAL_PARAMS: Readonly<Record<string, number>> = { round: 1 }

export function emptyState(metric = ''): BuilderState {
  return { metric, labels: [], operations: [] }
}

/** A new operation with the values its spec starts with. */
export function newOperation(id: string): Operation | null {
  const spec = specOf(id)
  if (!spec) return null
  const op: Operation = { id, params: spec.params.map((p) => p.default) }
  if (spec.kind === 'aggregation' || spec.grouped) op.labels = []
  if (spec.kind === 'query') op.nested = emptyState()
  return op
}

/** What a range function reads: it takes the selector itself, so it is the first of the chain. */
export function isRangeOperation(op: Operation): boolean {
  return specOf(op.id)?.kind === 'range'
}

/**
 * The state with the operation added: a range function goes first (it reads the selector's samples, so nothing but
 * another range function can come before it, and a second would read a vector), any other goes last. A state that
 * already starts with a range function takes no second one.
 */
export function addOperation(state: BuilderState, id: string): BuilderState {
  const op = newOperation(id)
  if (!op) return state
  if (isRangeOperation(op)) {
    if (state.operations.length > 0 && isRangeOperation(state.operations[0])) return state
    return { ...state, operations: [op, ...state.operations] }
  }
  return { ...state, operations: [...state.operations, op] }
}

export function removeOperation(state: BuilderState, index: number): BuilderState {
  return { ...state, operations: state.operations.filter((_, i) => i !== index) }
}

export function moveOperation(state: BuilderState, index: number, by: -1 | 1): BuilderState {
  const to = index + by
  if (to < 0 || to >= state.operations.length) return state
  const ops = state.operations.slice()
  ;[ops[index], ops[to]] = [ops[to], ops[index]]
  return { ...state, operations: ops }
}

export function setOperation(state: BuilderState, index: number, op: Operation): BuilderState {
  return { ...state, operations: state.operations.map((o, i) => (i === index ? op : o)) }
}

export function addLabel(state: BuilderState, label: LabelFilter = { label: '', op: '=', value: '' }): BuilderState {
  return { ...state, labels: [...state.labels, label] }
}

export function setLabel(state: BuilderState, index: number, label: LabelFilter): BuilderState {
  return { ...state, labels: state.labels.map((l, i) => (i === index ? label : l)) }
}

export function removeLabel(state: BuilderState, index: number): BuilderState {
  return { ...state, labels: state.labels.filter((_, i) => i !== index) }
}
