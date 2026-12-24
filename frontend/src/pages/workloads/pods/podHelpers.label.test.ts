import { describe, expect, it } from 'vitest'
import { labelSelectorError } from './podHelpers'

const refused = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })

describe('the words under the label selector box', () => {
  it('are the server\'s when it refused the selector', () => {
    expect(labelSelectorError(refused(400, 'label_selector: unable to parse requirement'))).toBe('label_selector: unable to parse requirement')
  })

  it('are not a 400 about something else (a namespace name) and not another failure', () => {
    expect(labelSelectorError(refused(400, 'invalid namespace name "Bad_Name"'))).toBeNull()
    expect(labelSelectorError(refused(500, 'label_selector: boom'))).toBeNull()
    expect(labelSelectorError(null)).toBeNull()
  })
})
