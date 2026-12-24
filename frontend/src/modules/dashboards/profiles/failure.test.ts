import { describe, expect, it } from 'vitest'

import { profileFailure } from './failure'

describe('profileFailure', () => {
  it('is null when nothing failed', () => {
    expect(profileFailure([null, undefined])).toBeNull()
  })
  it('gives the server words of the first failed read', () => {
    const refused = { response: { status: 403, data: { detail: ' reading profiles needs resource.pod.read ' } }, message: 'Request failed with status code 403' }
    expect(profileFailure([null, refused])).toBe('reading profiles needs resource.pod.read')
    expect(profileFailure([new Error('boom'), refused])).toBe('boom')
  })
  it('falls back to the client message when the server wrote none', () => {
    expect(profileFailure([{ response: { status: 429, data: {} }, message: 'Request failed with status code 429' }])).toBe('Request failed with status code 429')
  })
})
