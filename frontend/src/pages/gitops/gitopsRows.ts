import { argoAppUrl, type ArgoConfig } from '@/components/resource-detail/gitops'
import type { GitopsItem, GitopsKind, GitopsList, GitopsStage, GitopsToolId } from '@/services/api'

// What the GitOps lists do with the answer, away from the page: the chips' counts, the filters, the order, the notice lines and
// the layer the floating chat is told. The stage of every object comes from the server (services/pkg/gitops), the same
// words the AI tool reads, and an object with no stage is unknown — never ok.

const STAGE_RANK: Record<GitopsStage, number> = { critical: 3, warning: 2, unknown: 1, ok: 0 }

export const stageOf = (item: Pick<GitopsItem, 'stage'>): GitopsStage => (item.stage in STAGE_RANK ? item.stage : 'unknown')

/** A chip row of one status: its value is what the objects carry, its stage says its colour. */
export interface FacetSpec {
  id: string
  /** the title of the chip row's group */
  label: string
  valueOf: (item: GitopsItem) => string
  stageOf: (item: GitopsItem) => GitopsStage
  /** the values in the order the chips are drawn; any other value found follows them */
  order: string[]
}

const stage = (value: unknown): GitopsStage => (typeof value === 'string' && value in STAGE_RANK ? (value as GitopsStage) : 'unknown')

export function facetSpecs(tool: GitopsToolId): FacetSpec[] {
  switch (tool) {
    case 'argocd':
      return [
        { id: 'sync', label: 'Sync', valueOf: (i) => i.sync?.status || 'Unknown', stageOf: (i) => stage(i.sync_stage), order: ['Synced', 'OutOfSync', 'Unknown'] },
        {
          id: 'health',
          label: 'Health',
          valueOf: (i) => i.health?.status || 'Unknown',
          stageOf: (i) => stage(i.health_stage),
          order: ['Healthy', 'Progressing', 'Suspended', 'Missing', 'Degraded', 'Unknown'],
        },
      ]
    case 'flux':
      return [{ id: 'ready', label: 'Ready', valueOf: (i) => (typeof i.ready === 'object' && i.ready?.status) || 'Unknown', stageOf: (i) => stageOf(i), order: ['True', 'False', 'Unknown'] }]
    default:
      return [
        { id: 'phase', label: 'Phase', valueOf: (i) => i.phase || 'Unknown', stageOf: (i) => stageOf(i), order: ['Healthy', 'Progressing', 'Paused', 'Degraded', 'Unknown'] },
      ]
  }
}

export interface Filters {
  search: string
  /** chip row id → the chosen value */
  chosen: Record<string, string | undefined>
}

const matchesSearch = (item: GitopsItem, search: string): boolean => {
  const q = search.trim().toLowerCase()
  if (!q) return true
  return [item.name, item.namespace, item.project, item.kind].some((v) => typeof v === 'string' && v.toLowerCase().includes(q))
}

/** The objects that pass the search and the chosen chips, leaving out the chip row `except` (its own counts do not follow its own choice). */
export function filtered(items: GitopsItem[], specs: FacetSpec[], filters: Filters, except?: string): GitopsItem[] {
  return items.filter((item) => {
    if (!matchesSearch(item, filters.search)) return false
    return specs.every((spec) => spec.id === except || !filters.chosen[spec.id] || spec.valueOf(item) === filters.chosen[spec.id])
  })
}

export interface FacetOption {
  value: string
  count: number
  stage: GitopsStage
}

/** One chip row: every value the list has (and the chosen one), each counted among the objects the other filters leave, so a chip says what choosing it would show. */
export function facetOptions(items: GitopsItem[], specs: FacetSpec[], spec: FacetSpec, filters: Filters): FacetOption[] {
  const others = filtered(items, specs, filters, spec.id)
  const stages = new Map<string, GitopsStage>()
  for (const item of items) {
    const value = spec.valueOf(item)
    const s = spec.stageOf(item)
    // two objects of one value with different stages would read as one chip; the more serious colours it
    if (!stages.has(value) || STAGE_RANK[s] > STAGE_RANK[stages.get(value)!]) stages.set(value, s)
  }
  const chosen = filters.chosen[spec.id]
  if (chosen && !stages.has(chosen)) stages.set(chosen, 'unknown')
  const counts = new Map<string, number>()
  for (const item of others) counts.set(spec.valueOf(item), (counts.get(spec.valueOf(item)) ?? 0) + 1)
  const rank = (v: string) => {
    const i = spec.order.indexOf(v)
    return i < 0 ? spec.order.length : i
  }
  return [...stages.entries()]
    .map(([value, s]) => ({ value, count: counts.get(value) ?? 0, stage: s }))
    .sort((a, b) => rank(a.value) - rank(b.value) || a.value.localeCompare(b.value))
}

/** Problems first (critical, warning, unknown, then ok), then by namespace and name. */
export function inProblemOrder(items: GitopsItem[]): GitopsItem[] {
  return [...items].sort(
    (a, b) =>
      STAGE_RANK[stageOf(b)] - STAGE_RANK[stageOf(a)] ||
      (a.namespace ?? '').localeCompare(b.namespace ?? '') ||
      a.name.localeCompare(b.name),
  )
}

/** The repository or chart of an Argo CD Application as one cell: the first source, with how many more there are. */
export function sourceText(item: GitopsItem): string {
  if (typeof item.source === 'string') return item.source
  const sources = item.sources && item.sources.length ? item.sources : item.source ? [item.source] : []
  const first = sources[0]
  if (!first) return ''
  const where = first.chart ? first.chart : [shortRepo(first.repo), first.path].filter(Boolean).join(' · ')
  const rev = first.target_revision ? ` @ ${first.target_revision}` : ''
  return `${where}${rev}${sources.length > 1 ? ` (+${sources.length - 1})` : ''}`
}

const shortRepo = (repo?: string): string => (repo ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\.git$/, '')

export function destinationText(item: GitopsItem): string {
  const d = item.destination
  if (!d) return ''
  const cluster = d.name || (d.server && /kubernetes\.default\.svc/.test(d.server) ? 'in-cluster' : d.server) || ''
  return [cluster, d.namespace].filter(Boolean).join(' / ')
}

export function readyText(item: GitopsItem): string {
  if (typeof item.ready === 'object' && item.ready) return item.ready.status
  return ''
}

/** The Ready/Desired cell of a Rollout: empty for the other tools. */
export function replicasText(item: GitopsItem): string {
  return typeof item.ready === 'number' && typeof item.desired === 'number' ? `${item.ready}/${item.desired}` : ''
}

/** The kinds a read did not give rows for, by why — the notice's lines and the chat's words come from this one place. */
export interface KindProblems {
  forbidden: string[]
  forbiddenIn: { kind: string; namespaces: string[] }[]
  failed: { kind: string; reason: string }[]
  notInstalled: string[]
  /** Kinds the list was cut before: not read, which is not that they hold none. */
  notRead: string[]
}

export function kindProblems(kinds: GitopsKind[]): KindProblems {
  const out: KindProblems = { forbidden: [], forbiddenIn: [], failed: [], notInstalled: [], notRead: [] }
  for (const k of kinds) {
    const name = k.kind || k.crd
    if (!k.served) out.notInstalled.push(k.crd)
    else if (k.not_read) out.notRead.push(name)
    else if (k.forbidden) out.forbidden.push(name)
    else {
      if (k.forbidden_namespaces?.length) out.forbiddenIn.push({ kind: name, namespaces: k.forbidden_namespaces })
      if (k.error) out.failed.push({ kind: name, reason: k.error })
    }
  }
  return out
}

/** Every kind the tool reads is missing from the cluster: the screen says it is not installed, not that it holds nothing. */
export const noneInstalled = (kinds: GitopsKind[]): boolean => kinds.length > 0 && kinds.every((k) => !k.served)

/** Every kind the cluster has was refused (or failed) and none gave a row: the screen gives the reasons and no count. */
export const nothingRead = (kinds: GitopsKind[]): boolean => {
  const served = kinds.filter((k) => k.served)
  return served.length > 0 && served.every((k) => k.forbidden || (k.error && k.count === 0))
}

const CHAT_ROWS = 20

/**
 * What the floating chat is told of the list in view: the same states the screen draws (reading, refused, failed, not
 * installed, empty), how many objects show of how many, the counts by chip, and the problems first. It holds no repository
 * or cluster address.
 */
export function chatLayer(args: {
  tool: GitopsToolId
  cluster: string
  list: GitopsList | undefined
  filters: Filters
  read: { loading: boolean; refused?: string; failed?: { status?: number; reason: string } }
}): { summary: string; data: Record<string, unknown> } {
  const { tool, cluster, list, filters, read } = args
  const base: Record<string, unknown> = { screen: 'gitops', tool, cluster }
  if (read.refused) return { summary: `${tool} list of cluster ${cluster}: refused`, data: { ...base, refused: read.refused } }
  if (read.failed) return { summary: `${tool} list of cluster ${cluster}: could not be read`, data: { ...base, failed: read.failed } }
  if (!list) return { summary: `${tool} list of cluster ${cluster}: reading`, data: { ...base, loading: read.loading } }
  const specs = facetSpecs(tool)
  const shown = inProblemOrder(filtered(list.items, specs, filters))
  const problems = kindProblems(list.kinds)
  const counts: Record<string, Record<string, number>> = {}
  for (const spec of specs) counts[spec.id] = Object.fromEntries(facetOptions(list.items, specs, spec, filters).map((o) => [o.value, o.count]))
  const data: Record<string, unknown> = {
    ...base,
    shown: shown.length,
    total: list.total,
    truncated: list.truncated || undefined,
    filters: { search: filters.search || undefined, ...Object.fromEntries(Object.entries(filters.chosen).filter(([, v]) => v)) },
    counts,
    not_installed: noneInstalled(list.kinds) ? true : problems.notInstalled.length ? problems.notInstalled : undefined,
    forbidden_kinds: problems.forbidden.length ? problems.forbidden : undefined,
    forbidden_in: problems.forbiddenIn.length ? problems.forbiddenIn : undefined,
    failed_kinds: problems.failed.length ? problems.failed : undefined,
    kinds_not_read: problems.notRead.length ? problems.notRead : undefined,
    read_only_in_namespaces: list.read_namespaces?.length ? list.read_namespaces : undefined,
    not_read: nothingRead(list.kinds) ? true : undefined,
    rows: shown.slice(0, CHAT_ROWS).map((i) => chatRow(tool, i)),
  }
  const tail = noneInstalled(list.kinds) ? ' (not installed)' : nothingRead(list.kinds) ? ' (not read)' : ''
  return { summary: `${tool} list of cluster ${cluster}: ${shown.length} of ${list.total}${tail}`, data }
}

function chatRow(tool: GitopsToolId, i: GitopsItem): Record<string, unknown> {
  const row: Record<string, unknown> = { name: i.name, namespace: i.namespace, stage: stageOf(i) }
  if (tool === 'argocd') Object.assign(row, { project: i.project, sync: i.sync?.status, health: i.health?.status, reason: i.operation?.stage === 'critical' ? i.operation.phase : i.health?.message })
  else if (tool === 'flux') Object.assign(row, { kind: i.kind, ready: readyText(i), reason: typeof i.ready === 'object' ? i.ready?.reason : undefined, suspended: i.suspended || undefined })
  else Object.assign(row, { strategy: i.strategy, phase: i.phase, step: i.step, weight: i.weight, reason: i.message })
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined && v !== ''))
}

/** The Argo CD page of an Application, by the same address the drawer's badge uses (argoAppUrl); none unless the chart names an http or https address. */
export function argoLink(cfg: ArgoConfig | undefined, item: GitopsItem): string | null {
  if (!cfg?.enabled || item.plural !== 'applications') return null
  const url = argoAppUrl(cfg, item.name)
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null
  } catch {
    return null
  }
}
