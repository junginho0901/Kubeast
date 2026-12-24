import { describe, expect, it } from 'vitest'

import type { ImportInput } from './model'
import { DASHBOARD_LOCKED, failureOf, importBody, inputCounts, inputValue, restoreVersion, saveDashboard } from './writes'

const input = (name: string, value: string, used = true): ImportInput => ({ name, label: name, description: '', value, empty: value === '', used })
const FIELDS = { name: '', folder: '', cluster: '', visibility: 'private' as const, message: '' }

describe('the values a shared file asks for', () => {
  it('shows the person\'s edit before the service\'s value and counts the empty boxes a panel uses, never the values', () => {
    const boxes = [input('VAR_A', 'prod'), input('VAR_B', ''), input('VAR_C', '', false)]
    expect(inputValue(boxes[0], {})).toBe('prod')
    expect(inputValue(boxes[0], { VAR_A: 'stage' })).toBe('stage')
    expect(inputCounts(boxes, {})).toEqual({ asked: 3, empty: 1 })
    expect(inputCounts(boxes, { VAR_B: 'x', VAR_A: '' })).toEqual({ asked: 3, empty: 1 })
  })

  it('sends the edited values with the import and nothing when none were edited', () => {
    expect(importBody({}, FIELDS).inputs).toBeUndefined()
    expect(importBody({}, FIELDS, {}).inputs).toBeUndefined()
    expect(importBody({}, FIELDS, { VAR_A: 'stage' }).inputs).toEqual({ VAR_A: 'stage' })
  })
})

describe('a locked dashboard\'s 409', () => {
  const locked = { response: { status: 409, data: { detail: 'The dashboard is locked', code: DASHBOARD_LOCKED } } }
  it('is told from a version conflict and a taken name by its code', async () => {
    expect(failureOf(locked).code).toBe(DASHBOARD_LOCKED)
    const api = { validate: async () => ({ valid: true, problems: [] }), create: async () => { throw locked }, update: async () => { throw locked } }
    expect(await saveDashboard(api as never, { id: 'x', dashboard: { metadata: {}, spec: {} } as never })).toEqual({ kind: 'refused', reason: expect.any(String), locked: true })
    expect(await restoreVersion({ restore: async () => { throw locked } } as never, 'x', 1)).toMatchObject({ kind: 'refused', locked: true })
    const other = { response: { status: 409, data: { detail: 'Another of your dashboards is named x' } } }
    expect(await saveDashboard({ ...api, update: async () => { throw other } } as never, { id: 'x', dashboard: { metadata: {}, spec: {} } as never })).toMatchObject({ kind: 'nameTaken' })
  })
})
