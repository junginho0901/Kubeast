import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Bot } from 'lucide-react'

import { ActionFailure } from '@/components/ActionFailure'
import { RefreshFailure } from '@/components/RefreshFailure'
import { useHeldRead } from '@/hooks/useHeldRead'
import { api } from '@/services/api'
import { failureText } from '@/utils/failureText'
import { formatWhen } from '@/pages/admin/accessRequestFormat'
import { useMCPConfig } from './accountReady'

// Settings → AI agents signed in through the browser (chart mcp.oauth.enabled): what the person allowed, until when,
// and a button to take it back. Drawn only while the installation has MCP and its sign-in on; otherwise nothing.

export default function OAuthGrantsSection() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const { query: mcpQuery } = useMCPConfig()
  const mcp = mcpQuery.data
  const on = !!mcp?.oauth

  const grantsQuery = useQuery({ queryKey: ['oauth', 'grants'], queryFn: api.listOAuthGrants, enabled: on })
  // a refusal after the list was read takes it down; another failure keeps it with a failure line (heldRead)
  const grantsRead = useHeldRead(grantsQuery)
  const grants = { data: grantsRead.data, isError: grantsQuery.isError, error: grantsQuery.error }
  const [confirm, setConfirm] = useState<string | null>(null)
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeOAuthGrant(id),
    onSuccess: () => {
      setConfirm(null)
      queryClient.invalidateQueries({ queryKey: ['oauth', 'grants'] })
    },
  })

  if (!on || !mcp) return null
  const live = (grants.data ?? []).filter((g) => !g.revoked_at && new Date(g.expires_at).getTime() > Date.now())

  return (
    <div className="card" data-testid="account-oauth-grants">
      <div className="mb-3 flex items-center gap-3">
        <div className="rounded-lg bg-slate-700/50 p-2"><Bot className="h-5 w-5 text-slate-400" /></div>
        <div>
          <h2 className="text-lg font-semibold text-ink">{tr('oauth.grants.title', 'AI agents signed in')}</h2>
          <p className="text-sm text-slate-400">{tr('oauth.grants.subtitle', 'Agents you allowed in the browser. Each holds only the clusters and the role you picked, and stops at its expiry or when you revoke it.')}</p>
        </div>
      </div>
      <div className="text-xs text-slate-500">{tr('oauth.grants.command', 'Registration command (the agent opens your browser to ask)')}</div>
      <pre className="mt-1 mb-3 overflow-x-auto rounded-sm bg-slate-950/60 p-2 font-mono text-xs text-slate-300" data-testid="oauth-grants-command">
        {`claude mcp add --transport http kubeast ${window.location.origin}${mcp.path}`}
      </pre>

      {grantsRead.failure ? <RefreshFailure failure={grantsRead.failure} /> : null}
      {grants.isError && !grants.data ? (
        <p className="text-sm text-slate-400" data-testid="oauth-grants-failed">{tr('oauth.grants.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(grants.error) })}</p>
      ) : live.length === 0 ? (
        <p className="text-sm text-slate-400" data-testid="oauth-grants-empty">{tr('oauth.grants.empty', 'No agent is signed in.')}</p>
      ) : (
        <div className="space-y-1.5" data-testid="oauth-grants-list" data-list-bounded="agents one person allowed by hand">
          {live.map((g) => (
            <div key={g.id}>
              <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-900/40 px-3 py-2" data-testid={`oauth-grant-row-${g.id}`}>
                <div className="min-w-0">
                  <div className="break-all text-sm font-medium text-ink">{g.client_name || g.client_id}</div>
                  <div className="break-words text-xs text-slate-400">
                    {(g.cluster_ids ?? []).join(', ')} · {g.role_ceiling} · {tr('oauth.grants.expires', 'expires {{time}}', { time: formatWhen(g.expires_at) })}
                    {' · '}
                    {g.last_used_at ? tr('oauth.grants.lastUsed', 'last used {{time}}', { time: formatWhen(g.last_used_at) }) : tr('oauth.grants.never', 'never used')}
                  </div>
                </div>
                {confirm === g.id ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" data-testid={`oauth-grant-revoke-confirm-${g.id}`} disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)} className="rounded-lg bg-red-600 px-2 py-1 text-xs text-white hover-shade disabled:opacity-50">
                      {tr('oauth.grants.confirmRevoke', 'Revoke now')}
                    </button>
                    <button type="button" onClick={() => setConfirm(null)} className="rounded-lg border border-slate-600 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700">
                      {tr('oauth.grants.cancel', 'Cancel')}
                    </button>
                  </div>
                ) : (
                  <button type="button" data-testid={`oauth-grant-revoke-${g.id}`} onClick={() => { revoke.reset(); setConfirm(g.id) }} className="shrink-0 rounded-lg border border-slate-600 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700">
                    {tr('oauth.grants.revoke', 'Revoke')}
                  </button>
                )}
              </div>
              {revoke.variables === g.id && <ActionFailure error={revoke.error} action="revoke" testId={`oauth-grant-error-${g.id}`} className="mt-1 px-3 text-xs" />}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
