import type { StepDef } from './playbooks'
import type { RouteCheck } from './routeCheck'

// One row of presses. Nothing here moves on its own: `press` is the only thing that does anything, it does one step, and
// a step runs only when it is the next one the person has not done. The number of model calls is what the server's
// answers say they made (one for a step whose reads found numbers, none otherwise), never an estimate.

export interface SeriesRow { series: string; last: number; min: number; max: number; trend: string }
export interface QueryRow { ref_id: string; what: string; series_total: number; series: SeriesRow[] }

export interface StepAnswer {
  say: string
  noData: boolean
  invalid: boolean
  reads: number
  notes: string[]
  modelCalls: number
  rows: QueryRow[]
  // the route step's answer, which is objects and not series
  routes?: RouteCheck
}

export interface Run {
  done: readonly string[]
  answers: Readonly<Record<string, StepAnswer>>
  // presses that went out, and the model calls the answers report
  presses: number
  modelCalls: number
}

export const emptyRun: Run = { done: [], answers: {}, presses: 0, modelCalls: 0 }

// The step a press may do now: the first of the shown steps not done yet.
export function nextStep(steps: readonly StepDef[], run: Run): StepDef | null {
  return steps.find((s) => !run.done.includes(s.id)) ?? null
}

// Does the step `id` and returns the run with its answer. A step that is not the next one is not done (the run comes back
// as it was); a failed call counts as a press that went out but is not done, so the person may press it again.
export async function press(
  steps: readonly StepDef[], run: Run, id: string,
  ask: (step: StepDef) => Promise<StepAnswer>,
): Promise<{ run: Run; error: unknown }> {
  const step = nextStep(steps, run)
  if (!step || step.id !== id) return { run, error: null }
  if (!step.server) {
    return { run: { ...run, done: [...run.done, step.id], presses: run.presses + 1 }, error: null }
  }
  try {
    const answer = await ask(step)
    return {
      run: {
        done: [...run.done, step.id], answers: { ...run.answers, [step.id]: answer },
        presses: run.presses + 1, modelCalls: run.modelCalls + answer.modelCalls,
      },
      error: null,
    }
  } catch (error) {
    return { run: { ...run, presses: run.presses + 1 }, error }
  }
}

// A failed step may have called the model (the server's 502 after it did): the count of model calls then is the server's
// audit rows', not this screen's; the screen counts only what answered.
