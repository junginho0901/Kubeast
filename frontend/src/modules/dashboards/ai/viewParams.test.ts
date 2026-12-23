import { describe, expect, it } from 'vitest'

import { clearPicked, hasPicked } from './viewParams'

describe('taking back what a person picked on a view', () => {
  it('takes out every variable value and the viewer filters, and nothing else', () => {
    const p = new URLSearchParams('from=now-6h&to=now&tab=2&viewPanel=cpu&var-ns=a&var-ns=b&var-adhoc=pod|%3D|x&filter=k|%3D|v&tz=UTC')
    expect(hasPicked(p)).toBe(true)
    clearPicked(p)
    expect(p.toString()).toBe('from=now-6h&to=now&tab=2&viewPanel=cpu&tz=UTC')
    expect(hasPicked(p)).toBe(false)
  })
  it('offers nothing when the address holds none', () => {
    expect(hasPicked(new URLSearchParams('from=now-1h'))).toBe(false)
  })
})
