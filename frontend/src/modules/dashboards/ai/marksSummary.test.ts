import { describe, expect, it } from 'vitest'

import { marksByTask } from './marksSummary'

describe('the dashboard AI marks added up per task', () => {
  it('folds screens and models together, busiest task first, reasons most given first', () => {
    const out = marksByTask({
      rows: [
        { surface: 'editor', task: 'fix_query', model: 'm-1', up: 1, down: 2 },
        { surface: 'explore', task: 'write_query', model: 'm-1', up: 5, down: 0 },
        { surface: 'view', task: 'fix_query', model: 'm-2', up: 2, down: 1 },
      ],
      reasons: [
        { task: 'fix_query', reason: 'slow', count: 1 },
        { task: 'fix_query', reason: 'wrong', count: 2 },
      ],
      truncated: false,
    })
    expect(out.map((m) => [m.task, m.up, m.down])).toEqual([['fix_query', 3, 3], ['write_query', 5, 0]])
    expect(out[0].reasons).toEqual([{ reason: 'wrong', count: 2 }, { reason: 'slow', count: 1 }])
    expect(out[1].reasons).toEqual([])
  })

  it('is empty with no marks', () => {
    expect(marksByTask({ rows: [], reasons: [], truncated: false })).toEqual([])
  })
})
