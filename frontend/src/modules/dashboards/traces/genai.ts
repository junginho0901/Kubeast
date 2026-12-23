// A GenAI span (OpenTelemetry's gen_ai.* attributes): its model, operation and token counts, and the input and output
// text it carries. It is read from the attributes of a span already read; a span with no gen_ai attribute is not GenAI,
// and nothing GenAI is drawn for a trace without one. The text is shown to the person who may read the span; what
// the AI tools read leaves it out (tool-server trace_genai.go).

import type { TraceSpan } from './traceModel'

export interface GenAI {
  system?: string
  operation?: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  input: string
  output: string
}

const num = (v: string | undefined): number | undefined => {
  if (v === undefined || v.trim() === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

const INPUT_PREFIXES = ['gen_ai.prompt', 'gen_ai.input.', 'gen_ai.system_instructions', 'gen_ai.request.messages', 'gen_ai.tool.call.arguments']
const OUTPUT_PREFIXES = ['gen_ai.completion', 'gen_ai.output.', 'gen_ai.response.messages', 'gen_ai.tool.call.result']

export const isGenAI = (span: TraceSpan): boolean => Object.keys(span.attributes ?? {}).some((k) => k.startsWith('gen_ai.'))

const gather = (attrs: Record<string, string>, prefixes: string[]): string =>
  Object.keys(attrs).filter((k) => prefixes.some((p) => k.startsWith(p))).sort().map((k) => attrs[k]).filter((v) => v !== '').join('\n\n')

/** What a span says as a GenAI call, or null when it has no gen_ai attribute. */
export function genAIOf(span: TraceSpan): GenAI | null {
  const a = span.attributes ?? {}
  if (!isGenAI(span)) return null
  return {
    system: a['gen_ai.system'] || a['gen_ai.provider.name'] || undefined,
    operation: a['gen_ai.operation.name'] || undefined,
    model: a['gen_ai.response.model'] || a['gen_ai.request.model'] || undefined,
    inputTokens: num(a['gen_ai.usage.input_tokens'] ?? a['gen_ai.usage.prompt_tokens']),
    outputTokens: num(a['gen_ai.usage.output_tokens'] ?? a['gen_ai.usage.completion_tokens']),
    input: gather(a, INPUT_PREFIXES),
    output: gather(a, OUTPUT_PREFIXES),
  }
}

/** Whether the token column is drawn: only when some span of the trace is a GenAI span. */
export const hasGenAI = (spans: TraceSpan[]): boolean => spans.some(isGenAI)
