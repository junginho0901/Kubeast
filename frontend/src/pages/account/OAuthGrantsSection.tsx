import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Bot } from '@/components/ui/icons'

import { ActionFailure } from '@/components/ActionFailure'
import { RefreshFailure } from '@/components/RefreshFailure'
import { useHeldRead } from '@/hooks/useHeldRead'
import { api } from '@/services/api'
import { failureText } from '@/utils/failureText'
import { formatWhen } from '@/pages/admin/accessRequestFormat'
import { useMCPConfig } from './accountReady'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { SectionHead } from '@/components/ui/SectionHead'
import { TagGroup } from '@/components/ui/TagGroup'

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
    <Card data-testid="account-oauth-grants">
      <div className="mb-3 flex items-center gap-3">
        <Callout className="p-2"><Bot className="h-5 w-5 text-fg-neutral-muted" /></Callout>
        <SectionHead
          title={tr('oauth.grants.title', 'AI agents signed in')}
          description={tr('oauth.grants.subtitle', 'Agents you allowed in the browser. Each holds only the clusters and the role you picked, and stops at its expiry or when you revoke it.')}
        />
      </div>
      <div className="text-xs text-fg-neutral-subtle">{tr('oauth.grants.command', 'Registration command (the agent opens your browser to ask)')}</div>
      <Callout className="mt-1 mb-3 p-2" data-testid="oauth-grants-command">
        <pre className="overflow-x-auto font-mono text-xs">{`claude mcp add --transport http kubeast ${window.location.origin}${mcp.path}`}</pre>
      </Callout>

      {grantsRead.failure ? <RefreshFailure failure={grantsRead.failure} /> : null}
      {grants.isError && !grants.data ? (
        <ResultSection size="small" tone="critical" data-testid="oauth-grants-failed" title={tr('oauth.grants.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(grants.error) })} />
      ) : live.length === 0 ? (
        <ResultSection size="small" data-testid="oauth-grants-empty" title={tr('oauth.grants.empty', 'No agent is signed in.')} />
      ) : (
        <div className="space-y-1.5" data-testid="oauth-grants-list" data-list-bounded="agents one person allowed by hand">
          {live.map((g) => (
            <div key={g.id}>
              <Callout className="px-3 py-2" data-testid={`oauth-grant-row-${g.id}`}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="break-all text-sm font-medium text-fg-neutral">{g.client_name || g.client_id}</div>
                    <TagGroup
                      size="t2"
                      className="break-words"
                      items={[
                        { label: (g.cluster_ids ?? []).join(', ') },
                        { label: g.role_ceiling },
                        { label: tr('oauth.grants.expires', 'expires {{time}}', { time: formatWhen(g.expires_at) }) },
                        { label: g.last_used_at ? tr('oauth.grants.lastUsed', 'last used {{time}}', { time: formatWhen(g.last_used_at) }) : tr('oauth.grants.never', 'never used') },
                      ]}
                    />
                  </div>
                  {confirm === g.id ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <ActionButton size="xsmall" variant="criticalSolid" data-testid={`oauth-grant-revoke-confirm-${g.id}`} loading={revoke.isPending} disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)}>
                        {tr('oauth.grants.confirmRevoke', 'Revoke now')}
                      </ActionButton>
                      <ActionButton size="xsmall" onClick={() => setConfirm(null)}>
                        {tr('oauth.grants.cancel', 'Cancel')}
                      </ActionButton>
                    </div>
                  ) : (
                    <ActionButton size="xsmall" data-testid={`oauth-grant-revoke-${g.id}`} onClick={() => { revoke.reset(); setConfirm(g.id) }} className="shrink-0">
                      {tr('oauth.grants.revoke', 'Revoke')}
                    </ActionButton>
                  )}
                </div>
              </Callout>
              {revoke.variables === g.id && <ActionFailure error={revoke.error} action="revoke" testId={`oauth-grant-error-${g.id}`} className="mt-1 px-3 text-xs" />}
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
