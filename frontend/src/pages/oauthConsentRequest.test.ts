import { describe, expect, it } from 'vitest'

import { requestOf, safeAddress } from './oauthConsentRequest'

describe('the consent page request', () => {
  it('reads the parameters of the agent request and nothing else', () => {
    const r = requestOf('?client_id=kbo_1&redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcb&code_challenge=abc&code_challenge_method=S256&state=s&resource=https%3A%2F%2Fk.example%2Fapi%2Fv1%2Fai%2Fmcp&scope=mcp%3Aread&extra=1')
    expect(r).toEqual({
      client_id: 'kbo_1',
      redirect_uri: 'http://127.0.0.1:3000/cb',
      code_challenge: 'abc',
      code_challenge_method: 'S256',
      state: 's',
      resource: 'https://k.example/api/v1/ai/mcp',
      scope: 'mcp:read',
    })
  })

  it('leaves a missing parameter empty', () => {
    expect(requestOf('').client_id).toBe('')
  })

  it('goes only to a web address', () => {
    expect(safeAddress('https://app.example.com/cb?code=x')).toBe('https://app.example.com/cb?code=x')
    expect(safeAddress('http://127.0.0.1:51000/cb?error=access_denied')).not.toBeNull()
    expect(safeAddress('javascript:alert(1)')).toBeNull()
    expect(safeAddress('data:text/html,x')).toBeNull()
    expect(safeAddress('/relative')).toBeNull()
    expect(safeAddress('')).toBeNull()
  })
})
