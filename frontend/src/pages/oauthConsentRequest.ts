import type { OAuthConsentRequest } from '@/services/api/oauth'

// What the consent page reads from its address: the parameters the agent's sign-in request carried (the server checked
// them already and sends them back with the decision, which checks them again).
export function requestOf(search: string): OAuthConsentRequest {
  const q = new URLSearchParams(search)
  const pick = (k: string) => q.get(k) ?? ''
  return {
    client_id: pick('client_id'),
    redirect_uri: pick('redirect_uri'),
    code_challenge: pick('code_challenge'),
    code_challenge_method: pick('code_challenge_method'),
    state: pick('state'),
    resource: pick('resource'),
    scope: pick('scope'),
  }
}

// Only a web address is gone to: the server builds it from the agent's registered one, and this holds the line.
export function safeAddress(to: string): string | null {
  try {
    const u = new URL(to)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}
