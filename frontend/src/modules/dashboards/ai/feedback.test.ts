import { describe, expect, it } from 'vitest'

import { FEEDBACK_REASONS, feedbackBody, isFeedbackTask, newAnswerId } from './feedback'

const mark = { cluster: 'c1', dashboardId: '', surface: 'editor', task: 'explain_panel', answerId: newAnswerId(), value: 'down', reason: 'wrong', model: 'gpt-5.1-2026-01-01' } as const

describe('a mark on an answer', () => {
  it('holds values from fixed lists and no text of a question, an answer or a query', () => {
    const body = feedbackBody(mark)
    expect(Object.keys(body).sort()).toEqual(['answer_id', 'cluster', 'model', 'reason', 'surface', 'task', 'value'])
    expect(body.answer_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(FEEDBACK_REASONS).toContain(body.reason)
  })

  it('leaves the reason out of a good mark, an empty dashboard out, and a model that is not a name out', () => {
    expect(feedbackBody({ ...mark, value: 'up' })).not.toHaveProperty('reason')
    expect(feedbackBody(mark)).not.toHaveProperty('dashboard_id')
    expect(feedbackBody({ ...mark, dashboardId: 'd1' })).toHaveProperty('dashboard_id', 'd1')
    expect(feedbackBody({ ...mark, model: 'this was a wrong answer' })).not.toHaveProperty('model')
  })

  it('takes a mark on the two transformation tasks and on no other task', () => {
    expect(isFeedbackTask('write_transform')).toBe(true)
    expect(isFeedbackTask('explain_transform')).toBe(true)
    expect(isFeedbackTask('explain_panel')).toBe(true)
    expect(isFeedbackTask('chat')).toBe(false)
    expect(feedbackBody({ ...mark, task: 'write_transform' })).toHaveProperty('task', 'write_transform')
  })

  it('makes a new id each time', () => {
    expect(newAnswerId()).not.toBe(newAnswerId())
  })
})
