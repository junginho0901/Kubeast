// MCP OAuth (chart mcp.oauth.enabled): what a person agreed to for AI agents that sign in through the browser, beside
// API keys. The consent page reads what the request asks and what the person may hand over, then sends the decision;
// the answer is the address the browser goes back to the agent with. These routes exist only while it is on.

import { client } from './client'

export interface OAuthConsentRequest {
  client_id: string
  redirect_uri: string
  code_challenge: string
  code_challenge_method: string
  state: string
  resource: string
  scope: string
}

export interface OAuthConsentInfo {
  client_name: string
  redirect_host: string
  redirect_loopback: boolean
  scope: string
  cluster_ids: string[]
  max_role_ceiling: 'Read' | 'Write'
  max_days: number
}

export interface OAuthGrant {
  id: string
  client_id: string
  client_name: string
  resource: string
  cluster_ids: string[] | null
  role_ceiling: string
  expires_at: string
  created_at: string
  last_used_at?: string
  revoked_at?: string
}

export interface OAuthDecision {
  decision: 'allow' | 'deny'
  cluster_ids?: string[]
  role_ceiling?: string
  expires_in_days?: number
}

export const oauthApi = {
  getOAuthConsentInfo: async (req: OAuthConsentRequest): Promise<OAuthConsentInfo> => {
    const { data } = await client.get('/auth/oauth/consent-info', { params: req })
    return {
      client_name: String(data?.client_name ?? ''),
      redirect_host: String(data?.redirect_host ?? ''),
      redirect_loopback: !!data?.redirect_loopback,
      scope: String(data?.scope ?? ''),
      cluster_ids: Array.isArray(data?.cluster_ids) ? data.cluster_ids : [],
      max_role_ceiling: data?.max_role_ceiling === 'Write' ? 'Write' : 'Read',
      max_days: Number(data?.max_days) || 30,
    }
  },

  // The address to send the browser to: the agent's own, with a code or an error.
  sendOAuthConsent: async (req: OAuthConsentRequest, decision: OAuthDecision): Promise<string> => {
    const { data } = await client.post('/auth/oauth/consent', { ...req, ...decision })
    return String(data?.redirect_to ?? '')
  },

  listOAuthGrants: async (): Promise<OAuthGrant[]> => {
    const { data } = await client.get('/auth/oauth/grants')
    return Array.isArray(data) ? data : []
  },

  revokeOAuthGrant: async (id: string): Promise<void> => {
    await client.delete(`/auth/oauth/grants/${encodeURIComponent(id)}`)
  },
}
