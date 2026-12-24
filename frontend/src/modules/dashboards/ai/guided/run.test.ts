import { describe, expect, it } from 'vitest'

import { PLAYBOOKS, PLAYBOOK_STEPS } from './playbooks'
import { emptyRun, nextStep, press, type StepAnswer } from './run'

const answer = (over: Partial<StepAnswer> = {}): StepAnswer => ({ say: 'x', noData: false, invalid: false, reads: 3, notes: [], modelCalls: 1, rows: [], ...over })

// A fake of the server: it counts the requests it got and answers as the real one does (one model call for a step whose
// reads found numbers). No model is reached from here.
function fake(over: Partial<StepAnswer> = {}) {
  const asked: string[] = []
  return { asked, ask: async (step: { id: string }) => { asked.push(step.id); return answer(over) } }
}

describe('the model calls of a row are the presses that asked the server', () => {
  for (const p of PLAYBOOKS) {
    it(`${p}: n presses of server steps make exactly n requests and n model calls, the first step none`, async () => {
      const steps = PLAYBOOK_STEPS[p]
      const { asked, ask } = fake()
      let run = emptyRun
      // opening and choosing the symptom ask nothing
      expect(asked).toEqual([])
      expect(nextStep(steps, run)?.id).toBe('first')
      for (const [i, s] of steps.entries()) {
        run = (await press(steps, run, s.id, ask)).run
        expect(run.presses).toBe(i + 1)
        expect(asked.length).toBe(i)
        expect(run.modelCalls).toBe(i)
      }
      expect(asked).toEqual(steps.slice(1).map((s) => s.id))
      expect(nextStep(steps, run)).toBeNull()
    })
  }

  it('moves nothing by itself: after a press no other step is asked', async () => {
    const steps = PLAYBOOK_STEPS.latency
    const { asked, ask } = fake()
    let run = (await press(steps, emptyRun, 'first', ask)).run
    run = (await press(steps, run, 'percentiles', ask)).run
    await new Promise((r) => setTimeout(r, 20))
    expect(asked).toEqual(['percentiles'])
    expect(nextStep(steps, run)?.id).toBe('pressure')
  })

  it('does a step only when it is the next one: no skipping, no repeating', async () => {
    const steps = PLAYBOOK_STEPS.errors
    const { asked, ask } = fake()
    const skipped = await press(steps, emptyRun, 'restarts', ask)
    expect(skipped.run).toBe(emptyRun)
    let run = (await press(steps, emptyRun, 'first', ask)).run
    run = (await press(steps, run, 'rates', ask)).run
    const again = await press(steps, run, 'rates', ask)
    expect(again.run).toBe(run)
    expect(asked).toEqual(['rates'])
  })

  it('counts a step that found no numbers as a press with no model call', async () => {
    const steps = PLAYBOOK_STEPS.saturation
    const { ask } = fake({ noData: true, modelCalls: 0, say: '' })
    let run = (await press(steps, emptyRun, 'first', ask)).run
    run = (await press(steps, run, 'cpu', ask)).run
    expect(run.presses).toBe(2)
    expect(run.modelCalls).toBe(0)
    expect(run.answers.cpu.noData).toBe(true)
  })

  it('keeps a failed step undone so the person may press it again, and adds no model call it did not see', async () => {
    const steps = PLAYBOOK_STEPS.workload
    let run = (await press(steps, emptyRun, 'first', async () => answer())).run
    const failed = await press(steps, run, 'replicas', async () => { throw new Error('502') })
    expect(failed.error).toBeInstanceOf(Error)
    expect(failed.run.done).toEqual(['first'])
    expect(failed.run.modelCalls).toBe(0)
    expect(nextStep(steps, failed.run)?.id).toBe('replicas')
    run = (await press(steps, failed.run, 'replicas', async () => answer())).run
    expect(run.done).toEqual(['first', 'replicas'])
    expect(run.modelCalls).toBe(1)
  })
})
