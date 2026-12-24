import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { ResultSection } from '@/components/ui/ResultSection'
import { failureText } from '@/utils/failureText'
import { api } from '@/services/api'
import { formatScope } from '@/pages/account/apiKeyFormat'
import { formatWhen } from '@/pages/admin/accessRequestFormat'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { Divider } from '@/components/ui/Divider'

// Admin → Users → detail: the user's API keys. An admin revokes but never
// issues a key for someone else.

interface Props {
  userID: string
  canEdit: boolean
  tr: (key: string, fallback: string, opts?: any) => string
}

export default function UserApiKeys({ userID, canEdit, tr }: Props) {
  const queryClient = useQueryClient()
  const { data: keys = [], error: keysError } = useQuery({ queryKey: ['api-keys', 'user', userID], queryFn: () => api.adminListUserAPIKeys(userID) })
  const [confirm, setConfirm] = useState<string | null>(null)
  const [revokedName, setRevokedName] = useState<string | null>(null)
  const revoke = useMutation({
    mutationFn: (id: string) => api.adminDeleteUserAPIKey(userID, id),
    onMutate: () => setRevokedName(null),
    onSuccess: (_, id) => {
      setRevokedName(keys.find((k) => k.id === id)?.name ?? id)
      setConfirm(null)
      queryClient.invalidateQueries({ queryKey: ['api-keys', 'user', userID] })
    },
  })

  return (
    <div data-testid="admin-user-api-keys">
      <h3 className="text-label-title text-fg-neutral-muted mb-2">{tr('apiKeys.admin.title', 'API keys')}</h3>
      <div className="space-y-3">
        <Divider className="mb-3" />
        {revokedName && <SnackbarNotice message={tr('apiKeys.revoked', 'Revoked: {{name}}', { name: revokedName })} tone="positive" testId="admin-api-key-revoked" onShown={() => setRevokedName(null)} />}
        {keys.length === 0 ? (
          keysError
            ? <ResultSection size="small" tone="critical" data-testid="admin-api-keys-read-error" title={tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(keysError) })} />
            : <p className="text-xs text-fg-neutral-muted">{tr('apiKeys.admin.empty', 'No API keys.')}</p>
        ) : (
          keys.map((k) => (
            <div key={k.id}>
            <div className="flex items-center justify-between gap-3 text-sm" data-testid={`admin-api-key-${k.id}`}>
              <div className="min-w-0">
                <div className="text-fg-neutral break-all">
                  <span className="font-medium">{k.name}</span>
                  <span className="ml-2 font-mono text-xs text-fg-neutral-muted">{k.key_prefix}…</span>
                </div>
                <div className="text-xs text-fg-neutral-muted break-words">
                  {formatScope(k, tr('apiKeys.allClusters', 'All clusters you can reach'))} · {k.role_ceiling} ·{' '}
                  {tr('apiKeys.expiresAt', 'expires {{time}}', { time: formatWhen(k.expires_at) })}
                </div>
              </div>
              {canEdit &&
                (confirm === k.id ? (
                  <ActionButton
                    size="xsmall"
                    variant="criticalSolid"
                    data-testid={`admin-api-key-revoke-confirm-${k.id}`}
                    loading={revoke.isPending}
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(k.id)}
                    className="shrink-0"
                  >
                    {tr('apiKeys.confirmRevoke', 'Revoke now')}
                  </ActionButton>
                ) : (
                  <ActionButton
                    size="xsmall"
                    data-testid={`admin-api-key-revoke-${k.id}`}
                    onClick={() => { revoke.reset(); setConfirm(k.id) }}
                    className="shrink-0"
                  >
                    {tr('apiKeys.revoke', 'Revoke')}
                  </ActionButton>
                ))}
            </div>
            {revoke.variables === k.id && <ActionFailure error={revoke.error} action="revoke" testId={`admin-api-key-error-${k.id}`} className="mt-1 text-xs" />}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
