import type { VisibleDataLayer } from '@/components/PageContext'

export const MAX_LAYER_BYTES = 8192 // 레이어당 8KB (모달 raw 데이터 + overlay 수용)
const MAX_SUMMARY_LEN = 300

/**
 * `useAIContext` 가 등록 직전에 호출. summary 가 너무 길면 자르고,
 * data JSON 직렬화 바이트 수가 4KB 를 초과하면 배열을 절반씩 줄여가며 맞춤.
 *
 * 목적: LLM 프롬프트 토큰 비용 상한 + 안전한 컨텍스트 크기.
 */
export function enforceTokenBudget(layer: VisibleDataLayer): VisibleDataLayer {
  let summary = layer.summary
  if (summary.length > MAX_SUMMARY_LEN) {
    summary = summary.slice(0, MAX_SUMMARY_LEN - 1) + '…'
  }

  let data = layer.data
  if (data) {
    const serialized = JSON.stringify(data)
    const bytes = new Blob([serialized]).size
    if (bytes > MAX_LAYER_BYTES) {
      data = truncateData(data, MAX_LAYER_BYTES)
      if (import.meta.env.DEV) {
        console.warn(
          `[useAIContext] layer "${layer.source}" 의 data 가 ${bytes}B → ${MAX_LAYER_BYTES}B 로 절삭됨`,
        )
      }
    }
  }

  return { ...layer, summary, data }
}

type Cut = Record<string, { sent: number; of: number }>

const size = (v: unknown) => new Blob([JSON.stringify(v)]).size

// Rows go first, in halves, and `cut` says per array how many were sent of how many there were. The numbers beside them
// (stats, pagination, totals) stay: past the rows, every array goes to none before a number is touched.
function truncateData(
  data: Record<string, unknown>,
  maxBytes: number,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...data }
  const cut: Cut = {}
  const arrays = Object.keys(result).filter((k) => Array.isArray(result[k]))
  const fits = () => size({ ...result, cut }) <= maxBytes
  const sendOnly = (key: string, n: number) => {
    const arr = data[key] as unknown[]
    result[key] = arr.slice(0, n)
    cut[key] = { sent: n, of: arr.length }
  }
  const sent: Record<string, number> = {}
  for (const key of arrays) {
    sent[key] = (data[key] as unknown[]).length
    if (sent[key] === 0) sendOnly(key, 0)
  }
  // An array whose first row alone is over the budget (everything else sent as none) is cut to none now, so halving the others is not undone by it.
  // The others are counted at the smaller of the whole array and an empty one with its cut entry.
  const bare: Record<string, unknown> = { ...data }
  const bareCut: Cut = {}
  const small = new Set<string>()
  for (const key of arrays) {
    const entry = { sent: 0, of: (data[key] as unknown[]).length }
    if (size(data[key]) <= size([]) + size({ [key]: entry })) {
      small.add(key)
      continue
    }
    bare[key] = []
    bareCut[key] = entry
  }
  let zeroed = false
  for (const key of arrays) {
    if (sent[key] === 0) continue
    if (size({ ...bare, [key]: (data[key] as unknown[]).slice(0, 1), cut: { ...bareCut, [key]: { sent: 0, of: (data[key] as unknown[]).length } } }) > maxBytes) {
      sent[key] = 0
      sendOnly(key, 0)
      zeroed = true
    }
  }
  if (zeroed && fits()) return { ...result, cut }
  let halved = true
  while (halved) {
    halved = false
    for (const key of arrays) {
      if (sent[key] <= 1 || small.has(key)) continue
      sent[key] = Math.max(1, Math.floor(sent[key] / 2))
      sendOnly(key, sent[key])
      halved = true
      if (fits()) return { ...result, cut }
    }
  }
  for (const key of [...arrays].sort((a, b) => size(result[b]) - size(result[a]))) {
    sendOnly(key, 0)
    if (fits()) return { ...result, cut }
  }
  // Still over: the small fields stay, whatever is big goes.
  const kept: Record<string, unknown> = { __truncated__: true, summary: data.summary ?? null, cut }
  for (const [key, value] of Object.entries(result)) {
    if (!(key in kept) && size(value) <= 512) kept[key] = value
  }
  return kept
}
