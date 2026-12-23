// A trace file a person opens in the browser, read in the browser and sent nowhere: Jaeger's JSON export ({"data":[…]})
// and OTLP JSON (one {"resourceSpans":[…]} document, or one such document a line). Each trace becomes the same
// TraceAnswer a trace read from the store is, so the waterfall, the comparison and the tables draw it as they draw that.
// A file that is not one of them is an error with its line, not a guess.

import type { TraceAnswer, TraceSpan } from '../traceModel'

export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_TRACES_PER_FILE = 50
export const MAX_SPANS_PER_TRACE = 2000

export interface TraceFileError {
  // 1-based line of the file, 0 when the whole file is meant
  line: number
  // a key of dashboards.traces.files.errors.*
  code: 'too_large' | 'empty' | 'syntax' | 'format'
  // the parser's own words, when the code is syntax
  detail?: string
}

export interface TraceFileResult {
  file: string
  traces: TraceAnswer[]
  errors: TraceFileError[]
  // the traces the file holds beyond MAX_TRACES_PER_FILE, which are not shown
  cutTraces: number
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')

/** Nanoseconds since 1970 as a string or number (OTLP JSON gives a string, beyond what a number holds exactly) as a BigInt, 0n when it is none. */
const nanos = (v: unknown): bigint => {
  try {
    return typeof v === 'string' || typeof v === 'number' ? BigInt(v) : 0n
  } catch {
    return 0n
  }
}

const isoOfMs = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : '')

/** The 1-based line a JSON.parse failure points at, from the position or line the engine names; 1 when it names none. */
export function errorLine(text: string, message: string): number {
  const lc = /line (\d+)/.exec(message)
  if (lc) return Number(lc[1])
  const pos = /position (\d+)/.exec(message)
  if (pos) {
    const at = Math.min(Number(pos[1]), text.length)
    let line = 1
    for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) line++
    return line
  }
  return 1
}

// Past MAX_SPANS_PER_TRACE the spans kept are the failed ones first, then by start: the order the trace store's answer keeps
// its first spans in, which the waterfall's notice names.
function finish(traceId: string, all: TraceSpan[]): TraceAnswer {
  // one span to an ID, the first: the waterfall drops a repeat and the flame would put its time on the first's name
  const ids = new Set<string>()
  const spans = all.filter((s) => (ids.has(s.spanId) ? false : (ids.add(s.spanId), true)))
  const duplicateIds = all.length - spans.length
  const total = spans.length
  const kept =
    total > MAX_SPANS_PER_TRACE
      ? [...spans].sort((a, b) => Number(b.status === 'ERROR') - Number(a.status === 'ERROR') || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)).slice(0, MAX_SPANS_PER_TRACE)
      : spans
  return { traceId, spans: kept, total, hidden: 0, errors: kept.filter((s) => s.status === 'ERROR').length, truncated: total > kept.length, source: 'file', ...(duplicateIds > 0 ? { duplicateIds } : {}) }
}

// ---- Jaeger -------------------------------------------------------------------------------------------------------

function jaegerValue(v: unknown): string {
  return str(v)
}

function jaegerTrace(raw: unknown): TraceAnswer | null {
  if (!isObj(raw) || !Array.isArray(raw.spans)) return null
  const processes = isObj(raw.processes) ? raw.processes : {}
  const spans: TraceSpan[] = []
  for (const s of raw.spans) {
    if (!isObj(s) || typeof s.spanID !== 'string') continue
    const attributes: Record<string, string> = {}
    let error = false
    let kind: string | undefined
    for (const tag of Array.isArray(s.tags) ? s.tags : []) {
      if (!isObj(tag) || typeof tag.key !== 'string') continue
      if (tag.key === 'error' && (tag.value === true || tag.value === 'true')) error = true
      if (tag.key === 'span.kind') kind = str(tag.value)
      attributes[tag.key] = jaegerValue(tag.value)
    }
    const proc = isObj(processes[str(s.processID)]) ? (processes[str(s.processID)] as Json) : {}
    const service = str(proc.serviceName)
    const refs = Array.isArray(s.references) ? s.references.filter(isObj) : []
    const ref = refs.find((r) => r.refType === 'CHILD_OF') ?? refs[0]
    spans.push({
      spanId: s.spanID,
      parentSpanId: ref ? str(ref.spanID) || undefined : undefined,
      service: service || undefined,
      name: str(s.operationName),
      kind,
      start: isoOfMs(Number(s.startTime) / 1000),
      durationMs: Number(s.duration) / 1000 || 0,
      status: error ? 'ERROR' : undefined,
      attributes: service ? { 'service.name': service, ...attributes } : attributes,
    })
  }
  return finish(str(raw.traceID).toLowerCase(), spans)
}

// ---- OTLP ---------------------------------------------------------------------------------------------------------

function otlpValue(v: unknown): string {
  if (!isObj(v)) return ''
  for (const k of ['stringValue', 'intValue', 'doubleValue', 'boolValue']) if (v[k] !== undefined) return str(v[k])
  return ''
}

function otlpAttrs(list: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const a of Array.isArray(list) ? list : []) if (isObj(a) && typeof a.key === 'string') out[a.key] = otlpValue(a.value)
  return out
}

const OTLP_KINDS = ['', 'internal', 'server', 'client', 'producer', 'consumer']

function otlpKind(k: unknown): string | undefined {
  if (typeof k === 'number') return OTLP_KINDS[k] || undefined
  const m = /SPAN_KIND_(\w+)/.exec(str(k))
  return m ? m[1].toLowerCase() : undefined
}

/** The spans of one OTLP document, by trace ID in the order the IDs first appear. */
function otlpDocument(doc: Json, into: Map<string, TraceSpan[]>): boolean {
  if (!Array.isArray(doc.resourceSpans)) return false
  for (const rs of doc.resourceSpans) {
    if (!isObj(rs)) continue
    const resource = otlpAttrs(isObj(rs.resource) ? rs.resource.attributes : undefined)
    const scopes = Array.isArray(rs.scopeSpans) ? rs.scopeSpans : Array.isArray(rs.instrumentationLibrarySpans) ? rs.instrumentationLibrarySpans : []
    for (const sc of scopes) {
      if (!isObj(sc) || !Array.isArray(sc.spans)) continue
      for (const s of sc.spans) {
        if (!isObj(s) || typeof s.spanId !== 'string' || typeof s.traceId !== 'string') continue
        const startNs = nanos(s.startTimeUnixNano)
        const endNs = nanos(s.endTimeUnixNano)
        const code = isObj(s.status) ? s.status.code : undefined
        const error = code === 2 || code === 'STATUS_CODE_ERROR'
        const attributes = { ...resource, ...otlpAttrs(s.attributes) }
        const list = into.get(s.traceId.toLowerCase()) ?? []
        list.push({
          spanId: s.spanId,
          parentSpanId: str(s.parentSpanId) || undefined,
          service: resource['service.name'] || undefined,
          namespace: resource['k8s.namespace.name'] || undefined,
          pod: resource['k8s.pod.name'] || undefined,
          name: str(s.name),
          kind: otlpKind(s.kind),
          start: isoOfMs(Number(startNs / 1000n) / 1000),
          durationMs: endNs > startNs ? Number(endNs - startNs) / 1e6 : 0,
          status: error ? 'ERROR' : undefined,
          statusMessage: isObj(s.status) && typeof s.status.message === 'string' && s.status.message ? s.status.message : undefined,
          attributes,
        })
        into.set(s.traceId.toLowerCase(), list)
      }
    }
  }
  return true
}

// ---- the file -----------------------------------------------------------------------------------------------------

function fromDocuments(docs: Json[], errors: TraceFileError[], lineOf: (i: number) => number): { traces: TraceAnswer[]; cut: number } {
  const jaeger: TraceAnswer[] = []
  const otlp = new Map<string, TraceSpan[]>()
  docs.forEach((doc, i) => {
    if (Array.isArray(doc.data)) {
      let any = false
      for (const raw of doc.data) {
        const trace = jaegerTrace(raw)
        if (trace) {
          jaeger.push(trace)
          any = true
        }
      }
      if (!any && doc.data.length > 0) errors.push({ line: lineOf(i), code: 'format' })
    } else if (!otlpDocument(doc, otlp)) {
      errors.push({ line: lineOf(i), code: 'format' })
    }
  })
  const traces = [...jaeger, ...[...otlp].map(([id, spans]) => finish(id, spans))]
  return { traces: traces.slice(0, MAX_TRACES_PER_FILE), cut: Math.max(0, traces.length - MAX_TRACES_PER_FILE) }
}

/** One file's text as traces, or the lines it is wrong at. Nothing here reads the network. */
export function parseTraceFile(file: string, text: string, size = text.length): TraceFileResult {
  const errors: TraceFileError[] = []
  if (size > MAX_FILE_BYTES) return { file, traces: [], errors: [{ line: 0, code: 'too_large' }], cutTraces: 0 }
  if (text.trim() === '') return { file, traces: [], errors: [{ line: 0, code: 'empty' }], cutTraces: 0 }
  let traces: TraceAnswer[]
  let cutTraces: number
  try {
    const doc: unknown = JSON.parse(text)
    ;({ traces, cut: cutTraces } = isObj(doc) ? fromDocuments([doc], errors, () => 1) : { traces: [], cut: 0 })
    if (!isObj(doc)) errors.push({ line: 1, code: 'format' })
  } catch (whole) {
    const lines = text.split('\n')
    const filled = lines.map((l, i) => ({ l, n: i + 1 })).filter((x) => x.l.trim() !== '')
    const read = filled.map(({ l, n }) => {
      try {
        return { n, d: JSON.parse(l) as unknown, e: '' }
      } catch (e) {
        return { n, d: undefined as unknown, e: e instanceof Error ? e.message : '' }
      }
    })
    // one JSON document a line (OTLP file exporters) when at least half of the lines are one; otherwise the file is one
    // JSON that is broken, and the error is that one's, not one for each of its lines
    if (filled.length < 2 || read.filter((r) => isObj(r.d)).length * 2 < filled.length) {
      const message = whole instanceof Error ? whole.message : ''
      return { file, traces: [], errors: [{ line: errorLine(text, message), code: 'syntax', detail: message }], cutTraces: 0 }
    }
    // each bad line is named
    const docs: Json[] = []
    const numbers: number[] = []
    for (const { n, d, e } of read) {
      if (isObj(d)) {
        docs.push(d)
        numbers.push(n)
      } else if (e !== '') errors.push({ line: n, code: 'syntax', detail: e })
      else errors.push({ line: n, code: 'format' })
    }
    ;({ traces, cut: cutTraces } = fromDocuments(docs, errors, (i) => numbers[i]))
  }
  if (traces.length === 0 && errors.length === 0) errors.push({ line: 1, code: 'format' })
  return { file, traces, errors, cutTraces }
}
