// 사용자 생성 모달. AdminUsers.tsx 에서 추출 (Phase 3.4.c).
//
// 부모는 open / form state (newUser + setter) / option lists / mutation /
// onClose 만 전달. mutation 은 ai_service 의 useResourceDelete 패턴처럼
// hook 으로 더 캡슐화 가능하나 현재 useUserCRUD 패턴 X 라 props 로 직접.

import type { UseMutationResult } from '@tanstack/react-query'
import type { RoleWithDetails } from '@/services/api'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { createRefusalText } from './bulkCreate'
import { USER_NAME_MAX } from '@/utils/nameLimits'

interface NewUser {
  name: string
  email: string
  password: string
  role_id: number
  team: string
  must_change_password: boolean
}

interface OrgOption {
  name: string
}

interface Props {
  open: boolean
  newUser: NewUser
  onChangeNewUser: (updater: (prev: NewUser) => NewUser) => void
  teamOptions: OrgOption[]
  roles: RoleWithDetails[]
  mutation: UseMutationResult<any, any, void>
  onClose: () => void
  // the server asks who the person is before the account is made: its window says so, not this one
  confirming?: boolean
  tr: (key: string, fallback: string, opts?: any) => string
}

export function CreateUserModal({
  open,
  newUser,
  onChangeNewUser,
  teamOptions,
  roles,
  mutation,
  onClose,
  confirming,
  tr,
}: Props) {
  if (!open) return null
  const incomplete = !newUser.name || !newUser.email || !newUser.password || !newUser.role_id
  // the form stays filled after a refusal, so the window has to say which field to change
  const refused = mutation.error?.response?.data
  const refusal: string = refused?.reason
    ? createRefusalText(tr, refused.reason, refused.reason_detail, refused)
    : refused?.detail || mutation.error?.message || ''
  return (
    <Dialog
      size="md"
      title={tr('adminUsers.createUserTitle', 'Add user')}
      subtitle={tr('adminUsers.createUserSubtitle', 'Create a new user account with a specified role.')}
      onClose={onClose}
      busy={mutation.isPending}
      testId="create-user-dialog"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={mutation.isPending}>
            {tr('adminUsers.form.cancel', 'Cancel')}
          </ActionButton>
          <ActionButton size="small" variant="brandSolid" type="submit" form="create-user-form" progressWords loading={mutation.isPending} disabled={mutation.isPending || incomplete}>
            {mutation.isPending
              ? tr('adminUsers.form.creating', 'Adding…')
              : tr('adminUsers.form.create', 'Add')}
          </ActionButton>
        </>
      }
    >
      <form
        id="create-user-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (incomplete) return
          mutation.mutate()
        }}
      >
        <Field label={tr('adminUsers.form.name', 'Name')} required>
          {(ids) => (
            <TextField
              {...ids}
              value={newUser.name}
              maxLength={USER_NAME_MAX}
              onChange={(e) => onChangeNewUser((p) => ({ ...p, name: e.target.value }))}
              className="w-full"
              placeholder={tr('adminUsers.form.namePlaceholder', 'Jane Doe')}
              autoFocus
            />
          )}
        </Field>

        <Select
          label={tr('adminUsers.form.team', 'Team')}
          placeholder={tr('adminUsers.form.selectTeam', 'Select team')}
          options={teamOptions.map((o) => ({ value: o.name, label: o.name }))}
          value={newUser.team}
          onChange={(v) => onChangeNewUser((p) => ({ ...p, team: v }))}
        />

        <Field label={tr('adminUsers.form.email', 'Email')} required>
          {(ids) => (
            <TextField
              {...ids}
              value={newUser.email}
              onChange={(e) => onChangeNewUser((p) => ({ ...p, email: e.target.value }))}
              className="w-full"
              placeholder="user@example.com"
              type="email"
            />
          )}
        </Field>

        <Field label={tr('adminUsers.form.password', 'Password')} required>
          {(ids) => (
            <TextField
              {...ids}
              value={newUser.password}
              onChange={(e) => onChangeNewUser((p) => ({ ...p, password: e.target.value }))}
              className="w-full"
              placeholder={tr('adminUsers.form.passwordPlaceholder', 'Initial password')}
              type="password"
            />
          )}
        </Field>

        {/* Global role = account level only. Admin (global superuser) or
            Member (access via per-cluster grants). Read/Write are granted
            per-cluster, not globally. */}
        <Field label={tr('adminUsers.form.role', 'Role')} required>
          {(ids) => (
            <Select
              id={ids.id}
              testId="create-user-role"
              value={String(newUser.role_id || 0)}
              onChange={(v) => onChangeNewUser((p) => ({ ...p, role_id: Number(v) }))}
              options={[
                { value: '0', label: tr('adminUsers.form.selectRole', 'Select role') },
                ...roles.filter((r) => r.name === 'Admin' || r.name === 'Member').map((r) => ({ value: String(r.id), label: r.name })),
              ]}
            />
          )}
        </Field>

        <Checkbox
          checked={newUser.must_change_password}
          onCheckedChange={(checked) => onChangeNewUser((p) => ({ ...p, must_change_password: checked }))}
          label={tr('adminUsers.form.mustChange', 'Ask for a new password at the first sign-in')}
          data-testid="create-user-must-change"
        />

        {mutation.isError && !confirming && (
          <Callout tone="critical" data-testid="create-user-error">
            {refusal
              ? tr('adminUsers.createUserRefused', 'Could not create the user: {{detail}}', { detail: refusal })
              : tr('adminUsers.createUserError', 'Could not create the user. Try again in a moment.')}
          </Callout>
        )}
      </form>
    </Dialog>
  )
}
