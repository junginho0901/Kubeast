import type { AIMarksSummary } from '../api'

export interface TaskMarks {
  task: string
  up: number
  down: number
  // the reasons of the bad marks, the most given first
  reasons: Array<{ reason: string; count: number }>
}

/** The summary's rows added up per task (the screens and models fold together), the tasks with the most marks first. */
export function marksByTask(s: AIMarksSummary): TaskMarks[] {
  const tasks = new Map<string, TaskMarks>()
  const of = (task: string) => {
    let t = tasks.get(task)
    if (!t) tasks.set(task, (t = { task, up: 0, down: 0, reasons: [] }))
    return t
  }
  for (const r of s.rows) {
    const t = of(r.task)
    t.up += r.up
    t.down += r.down
  }
  for (const r of s.reasons) of(r.task).reasons.push({ reason: r.reason, count: r.count })
  for (const t of tasks.values()) t.reasons.sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
  return [...tasks.values()].sort((a, b) => b.up + b.down - (a.up + a.down) || a.task.localeCompare(b.task))
}
