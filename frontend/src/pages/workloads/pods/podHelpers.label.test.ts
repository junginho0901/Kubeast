import { describe, expect, it } from 'vitest'
import { labelSelectorRefused } from './podHelpers'

const refused = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })

describe('a refusal of the label selector', () => {
  it('is a 400 that names it', () => {
    expect(labelSelectorRefused(refused(400, 'label_selector: unable to parse requirement'))).toBe(true)
  })

  it('is not a 400 about something else (a namespace name) and not another failure', () => {
    expect(labelSelectorRefused(refused(400, 'invalid namespace name "Bad_Name"'))).toBe(false)
    expect(labelSelectorRefused(refused(500, 'label_selector: boom'))).toBe(false)
    expect(labelSelectorRefused(null)).toBe(false)
  })
})
