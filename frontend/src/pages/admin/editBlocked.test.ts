import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { editBlock, EDIT_BLOCK_TEXT, type EditChecks } from './editBlocked'

const ok: EditChecks = { nameFilled: true, authComplete: true, serviceValid: true, promUrlProblem: null, lsAuthComplete: true, lsUrlProblem: null, lsServiceProblem: null, traceValid: true }

describe('the edit window says which field keeps Save off', () => {
  it('names the first refused field in page order, and nothing when none is', () => {
    expect(editBlock(ok)).toBeNull()
    expect(editBlock({ ...ok, nameFilled: false })).toBe('name')
    expect(editBlock({ ...ok, traceValid: false })).toBe('trace')
    expect(editBlock({ ...ok, promUrlProblem: 'scheme', traceValid: false })).toBe('promUrl')
    expect(editBlock({ ...ok, lsServiceProblem: 'invalid', lsAuthComplete: false })).toBe('lsService')
  })
  it('every refusal has a text in the footer, which stays in view', () => {
    for (const k of ['name', 'promAuth', 'promService', 'promUrl', 'lsAuth', 'lsUrl', 'lsService', 'trace'] as const) expect(EDIT_BLOCK_TEXT[k].key).toBe(`cluster.edit.blocked.${k}`)
    const s = readFileSync(join(__dirname, 'EditClusterDialog.tsx'), 'utf8')
    expect(s).toContain('data-testid="edit-blocked"')
    expect(s).toMatch(/footerStart=\{error \? <SaveFailure text=\{error\} \/> : block \?/)
  })
})
