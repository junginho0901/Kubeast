import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { ActionFailure } from '@/components/ActionFailure'
import { failureText } from '@/utils/failureText'
import { api } from '@/services/api'
import { formatScope } from '@/pages/account/apiKeyFormat'
import { formatWhen } from '@/pages/admin/accessRequestFormat'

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
      <h3 className="text-xs font-semibold text-slate-400 mb-2">{tr('apiKeys.admin.title', 'API keys')}</h3>
      <div className="border-t border-hairline pt-3 space-y-3">
        {revokedName && (
          <p role="status" data-testid="admin-api-key-revoked" className="text-xs break-words text-notice-text-succeeded">{tr('apiKeys.revoked', 'Revoked: {{name}}', { name: revokedName })}</p>
        )}
        {keys.length === 0 ? (
          keysError
            ? <p role="alert" data-testid="admin-api-keys-read-error" className="text-xs text-red-400 break-words">{tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(keysError) })}</p>
            : <p className="text-xs text-slate-500">{tr('apiKeys.admin.empty', 'No API keys')}</p>
        ) : (
          keys.map((k) => (
            <div key={k.id}>
            <div className="flex items-center justify-between gap-3 text-sm" data-testid={`admin-api-key-${k.id}`}>
              <div className="min-w-0">
                <div className="text-slate-200 break-all">
                  <span className="font-medium">{k.name}</span>
                  <span className="ml-2 font-mono text-xs text-slate-400">{k.key_prefix}…</span>
                </div>
                <div className="text-xs text-slate-400 break-words">
                  {formatScope(k, tr('apiKeys.allClusters', 'All clusters you can reach'))} · {k.role_ceiling} ·{' '}
                  {tr('apiKeys.expiresAt', 'expires {{time}}', { time: formatWhen(k.expires_at) })}
                </div>
              </div>
              {canEdit &&
                (confirm === k.id ? (
                  <button
                    type="button"
                    data-testid={`admin-api-key-revoke-confirm-${k.id}`}
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(k.id)}
                    className="shrink-0 rounded-lg bg-red-600 px-2 py-1 text-xs text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {tr('apiKeys.confirmRevoke', 'Revoke now')}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid={`admin-api-key-revoke-${k.id}`}
                    onClick={() => { revoke.reset(); setConfirm(k.id) }}
                    className="shrink-0 rounded-lg border border-slate-600 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
                  >
                    {tr('apiKeys.revoke', 'Revoke')}
                  </button>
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
