// What the Gateway API drawers write from conditions and references: the same words as the list pages and kubectl.

type Condition = { type?: unknown; status?: unknown }

const holds = (c: Condition, status: string) => String(c?.status ?? '').toLowerCase() === status

// A condition's status as kubectl's printer column prints it (`.status.conditions[?(@.type=="Programmed")].status`):
// True, False or Unknown as written, '-' without a condition of that type. A route's conditions are its parents'
// pooled: False when one parent says so, else True when one does, else the first parent's value.
export function conditionStatus(conditions: Condition[] | undefined, type: string): string {
  const of = (Array.isArray(conditions) ? conditions : []).filter((c) => String(c?.type) === type)
  const shown = of.find((c) => holds(c, 'false')) ?? of.find((c) => holds(c, 'true')) ?? of[0]
  return String(shown?.status ?? '') || '-'
}

// The conditions whose False says something is broken, the one that explains the others first.
const MUST_HOLD = ['Accepted', 'Programmed', 'ResolvedRefs']

// Whether a condition of that type holds: a parent says so and none denies it (gatewayrow's accepted, resolved_refs).
export function conditionHolds(conditions: Condition[] | undefined, type: string): boolean {
  return conditionStatus(conditions, type).toLowerCase() === 'true'
}

// The list pages' Status column (gatewayrow.summary): "<type>(False)" of the first of MUST_HOLD that does not hold,
// else PartiallyInvalid when it holds (some of a route's rules were dropped), else the first of `first` that holds, else the first condition that
// holds, else the first that does not as "<type>(False)", else Unknown.
export function conditionSummary(conditions: Condition[] | undefined, ...first: string[]): string {
  const list = (Array.isArray(conditions) ? conditions : []).filter((c) => String(c?.type ?? '') !== '')
  const broken = MUST_HOLD.find((type) => list.some((c) => String(c.type) === type && holds(c, 'false')))
  if (broken) return `${broken}(False)`
  if (list.some((c) => String(c.type) === 'PartiallyInvalid' && holds(c, 'true'))) return 'PartiallyInvalid'
  // an Accepted not yet True or False: the controller has not decided
  if (list.some((c) => String(c.type) === 'Accepted') && !list.some((c) => String(c.type) === 'Accepted' && holds(c, 'true'))) return 'Unknown'
  const named = first.find((type) => list.some((c) => String(c.type) === type && holds(c, 'true')))
  if (named) return named
  const yes = list.find((c) => holds(c, 'true'))
  if (yes) return String(yes.type)
  const no = list.find((c) => holds(c, 'false'))
  return no ? `${String(no.type)}(False)` : 'Unknown'
}

// Whether the Status column says a condition does not hold, or that some of a route's rules were dropped.
export function statusBroken(status: unknown): boolean {
  return status === 'PartiallyInvalid' || MUST_HOLD.some((type) => status === `${type}(False)`)
}

// The broken rows counted by the word their column shows and, apart from them, the rows it calls Unknown: no controller
// has judged those, which is no fault and not fine either (a Gateway whose class no controller serves stays so). said:
// both in words ('' none).
export function brokenRows(rows: ReadonlyArray<{ status?: string | null }>): { counts: Record<string, number>; unknown: number; mark: string; said: string } {
  const counts: Record<string, number> = {}
  let unknown = 0
  for (const { status } of rows) {
    if (status === 'Unknown') unknown += 1
    else if (status && statusBroken(status)) counts[status] = (counts[status] ?? 0) + 1
  }
  const words = Object.entries(counts).map(([status, n]) => `${status} ${n}`)
  return { counts, unknown, mark: words.length ? '⚠️ ' : '', said: [...words, ...(unknown ? [`Unknown ${unknown}`] : [])].join(', ') }
}

function text(value: unknown): string {
  if (value == null) return '-'
  const s = String(value)
  return s.length > 0 ? s : '-'
}

// A reference's group as Gateway API v1 defaults it: a parentRef's gateway.networking.k8s.io, a backendRef's the core
// group; an empty group set on the reference is the core group.
export const parentRefGroup = (ref: Record<string, any>): string => (typeof ref?.group === 'string' ? ref.group : 'gateway.networking.k8s.io')
export const backendRefGroup = (ref: Record<string, any>): string => (typeof ref?.group === 'string' ? ref.group : '')

// A parent or ancestor reference: Kind.group/name (ns=…, section=…, port=…).
export function formatParentRef(parentRef: Record<string, any>): string {
  if (!parentRef || typeof parentRef !== 'object') return '-'
  const group = text(parentRef.group)
  const kind = text(parentRef.kind)
  const namespace = text(parentRef.namespace)
  const name = text(parentRef.name)
  const sectionName = text(parentRef.sectionName || parentRef.section_name)
  const port = text(parentRef.port)

  const head = [kind, group !== '-' ? `.${group}` : '', `/${name}`].join('')
  const extras = [
    namespace !== '-' ? `ns=${namespace}` : '',
    sectionName !== '-' ? `section=${sectionName}` : '',
    port !== '-' ? `port=${port}` : '',
  ].filter(Boolean)

  if (extras.length === 0) return head
  return `${head} (${extras.join(', ')})`
}
