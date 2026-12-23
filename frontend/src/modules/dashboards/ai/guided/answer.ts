import type { QueryRow, StepAnswer } from './run'

// What the server's answer to one step holds, as the screen keeps it. The numbers are the server's code's; the model's
// words are `say`.
interface Wire {
  say?: string
  no_data?: boolean
  invalid?: boolean
  model_calls?: number
  summary?: { reads?: number; notes?: string[]; queries?: { ref_id: string; what?: string; series_total?: number; series?: { series: string; last: number; min: number; max: number; trend: string }[] }[] }
}

export function answerOf(w: Wire): StepAnswer {
  const rows: QueryRow[] = (w.summary?.queries ?? []).map((q) => ({
    ref_id: q.ref_id, what: q.what ?? '', series_total: q.series_total ?? 0,
    series: (q.series ?? []).slice(0, 3).map((s) => ({ series: s.series, last: s.last, min: s.min, max: s.max, trend: s.trend })),
  }))
  return {
    say: w.say ?? '', noData: !!w.no_data, invalid: !!w.invalid, reads: w.summary?.reads ?? 0,
    notes: w.summary?.notes ?? [], modelCalls: w.model_calls ?? 0, rows,
  }
}
