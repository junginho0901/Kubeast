// 사용자 상세 모달 (조회 + 편집). AdminUsers.tsx 에서 추출 (Phase 3.4.c).
//
// 부모는 detailUserId / rows / roles / 편집 state / mutation / hq+team options
// / canEditUsers / tr 모두 prop 으로 전달. props 가 많은 이유는 부모가 모든
// state 와 mutation 을 보유하기 때문 — useUserCRUD 같은 hook 으로 묶기엔
// 외부 setter 의존이 12+개라 ROI 낮아 그대로 둠.

import { ReadFailed } from '@/components/ReadFailed'
import { useQuery, type UseMutationResult } from '@tanstack/react-query'
import { api, type Member, type RoleWithDetails } from '@/services/api'
import { roleReachesEveryCluster } from '@/utils/adminAccess'
import ClusterRoleMatrix from '@/pages/admin/ClusterRoleMatrix'
import UserApiKeys from './UserApiKeys'
import { Pencil } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { USER_NAME_MAX } from '@/utils/nameLimits'
import { Avatar } from '@/components/ui/Avatar'
import { Divider } from '@/components/ui/Divider'

interface DetailDraft {
  name: string
  team: string
  role_id: number
}

interface OrgOption {
  name: string
}

interface Props {
  detailUserId: string | null
  rows: Member[]
  roles: RoleWithDetails[]
  // the roles could not be read: the user's permissions are not known, which is not "none"
  rolesError?: unknown
  rolesReading?: boolean
  onReadRolesAgain?: () => void
  detailEditing: boolean
  detailDraft: DetailDraft
  setDetailDraft: React.Dispatch<React.SetStateAction<DetailDraft>>
  setDetailEditing: (v: boolean) => void
  detailError: string | null
  setDetailError: (v: string | null) => void
  teamOptions: OrgOption[]
  canEditUsers: boolean
  closeDetail: () => void
  updateUserMutation: UseMutationResult<any, any, { userId: string; payload: any }>
  tr: (key: string, fallback: string, opts?: any) => string
}

export function UserDetailModal({
  detailUserId,
  rows,
  roles,
  rolesError,
  rolesReading,
  onReadRolesAgain,
  detailEditing,
  detailDraft,
  setDetailDraft,
  setDetailEditing,
  detailError,
  setDetailError,
  teamOptions,
  canEditUsers,
  closeDetail,
  updateUserMutation,
  tr,
}: Props) {
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30000 })
  if (!detailUserId) return null
  const u = rows.find((x) => x.id === detailUserId)
  if (!u) return null
  const userRole = roles.find((r) => r.id === (detailEditing ? detailDraft.role_id : u.role?.id ?? 0))
  const permissions = userRole?.permissions ?? []
  return (
    <Dialog
      size="mdl"
      body="scroll"
      title={tr('adminUsers.detail.title', 'User details')}
      subtitle={<span className="break-all">{u.email ?? '-'}</span>}
      icon={
        <Avatar letter={u.name} size={40} />
      }
      onClose={closeDetail}
      footerStart={canEditUsers && !detailEditing ? (
        <ActionButton
          size="xsmall"
          onClick={() => { setDetailEditing(true); setDetailError(null) }}
          prefixIcon={<Pencil className="w-3.5 h-3.5" />}
        >
          {tr('adminUsers.detail.edit', 'Edit')}
        </ActionButton>
      ) : undefined}
      footer={detailEditing ? (
        <>
          <ActionButton
            size="small"
            className="hit-area-40"
            onClick={() => {
              setDetailEditing(false)
              setDetailError(null)
              setDetailDraft({
                name: u.name,
                team: u.team ?? '',
                role_id: u.role?.id ?? 0,
              })
            }}
          >
            {tr('adminUsers.form.cancel', 'Cancel')}
          </ActionButton>
          <ActionButton
            size="small"
            variant="brandSolid"
            progressWords loading={updateUserMutation.isPending}
            disabled={updateUserMutation.isPending || !detailDraft.name.trim()}
            onClick={() => {
              const payload: { name?: string; team?: string; role_id?: number } = {}
              if (detailDraft.name.trim() !== u.name) payload.name = detailDraft.name.trim()
              if (detailDraft.team !== (u.team ?? '')) payload.team = detailDraft.team
              if (detailDraft.role_id !== (u.role?.id ?? 0)) payload.role_id = detailDraft.role_id
              if (Object.keys(payload).length === 0) {
                setDetailEditing(false)
                return
              }
              updateUserMutation.mutate({ userId: u.id, payload })
            }}
          >
            {updateUserMutation.isPending
              ? tr('adminUsers.detail.saving', 'Saving…')
              : tr('adminUsers.detail.save', 'Save')}
          </ActionButton>
        </>
      ) : (
        <ActionButton size="small" className="hit-area-40" onClick={closeDetail}>
          {tr('adminUsers.detail.close', 'Close')}
        </ActionButton>
      )}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          {detailEditing ? (
            <Field label={tr('adminUsers.form.name', 'Name')} required>
              {(ids) => (
                <TextField
                  {...ids}
                  value={detailDraft.name}
                  maxLength={USER_NAME_MAX}
                  onChange={(e) => setDetailDraft((p) => ({ ...p, name: e.target.value }))}
                  className="w-full"
                />
              )}
            </Field>
          ) : (
            <div>
              <p className="mb-1 text-label-title text-fg-neutral-muted">{tr('adminUsers.form.name', 'Name')}</p>
              <div className="py-2 text-sm text-fg-neutral break-all">{u.name}</div>
            </div>
          )}
          <div>
            <p className="mb-1 text-label-title text-fg-neutral-muted">{tr('adminUsers.form.email', 'Email')}</p>
            <div className="py-2 text-sm text-fg-neutral break-all">{u.email ?? '-'}</div>
          </div>
          {detailEditing ? (
            <Field label={tr('adminUsers.form.team', 'Team')}>
              {(ids) => (
                <Select
                  id={ids.id}
                  placeholder={tr('adminUsers.form.selectTeam', 'Select team')}
                  options={teamOptions.map((o) => ({ value: o.name, label: o.name }))}
                  value={detailDraft.team}
                  onChange={(v) => setDetailDraft((p) => ({ ...p, team: v }))}
                />
              )}
            </Field>
          ) : (
            <div>
              <p className="mb-1 text-label-title text-fg-neutral-muted">{tr('adminUsers.form.team', 'Team')}</p>
              <div className="py-2 text-sm text-fg-neutral break-all">{u.team || '-'}</div>
            </div>
          )}
          <div className="col-span-2">
            {detailEditing ? (
              /* Global role = account level (Admin / Member / Pending).
                 Cluster access is granted per-cluster below, not here. */
              <Field label={tr('adminUsers.form.role', 'Role')}>
                {(ids) => (
                  <Select
                    id={ids.id}
                    testId="user-detail-role"
                    value={String(detailDraft.role_id)}
                    onChange={(v) => setDetailDraft((p) => ({ ...p, role_id: Number(v) }))}
                    options={roles
                      .filter((r) => ['Admin', 'Member', 'Pending'].includes(r.name))
                      .map((r) => ({ value: String(r.id), label: r.name }))}
                  />
                )}
              </Field>
            ) : (
              <>
                <p className="mb-1 text-label-title text-fg-neutral-muted">{tr('adminUsers.form.role', 'Role')}</p>
                <div className="py-2 text-sm text-fg-neutral break-all">
                  {u.role?.name ?? '-'}
                </div>
              </>
            )}
          </div>
        </div>

        <div>
          <h3 className="text-label-title text-fg-neutral-muted mb-2">
            {tr('adminUsers.detail.permissions', 'Permissions')}
          </h3>
          <div>
            <Divider className="mb-3" />
            {roles.length === 0 && rolesError ? (
              <ReadFailed error={rolesError} onRetry={() => onReadRolesAgain?.()} data-testid="user-permissions-failed" />
            ) : rolesReading ? (
              <p className="text-xs text-fg-neutral-subtle" data-testid="user-permissions-reading">{tr('adminUsers.detail.permsReading', 'Reading the roles…')}</p>
            ) : permissions.length === 0 ? (
              <p className="text-xs text-fg-neutral-subtle">{tr('adminUsers.detail.noPerms', 'No permissions assigned.')}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {permissions.map((p) => (
                  <Badge key={p} className="font-mono">{p}</Badge>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* both read through admin.users.update APIs */}
        {canEditUsers && (
          <ClusterRoleMatrix
            userID={u.id}
            canEdit={canEditUsers}
            // the person has a role and no role could be read: what it reaches is not known
            userIsGlobalAdmin={roles.length === 0 && u.role ? null : roleReachesEveryCluster(permissions)}
            isSelf={!!me?.id && me.id === u.id}
          />
        )}

        {canEditUsers && <UserApiKeys userID={u.id} canEdit={canEditUsers} tr={tr} />}

        {detailError && (
          <Callout tone="critical">
            {detailError}
          </Callout>
        )}
      </div>
    </Dialog>
  )
}
