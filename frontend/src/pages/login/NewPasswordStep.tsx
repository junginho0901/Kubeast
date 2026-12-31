import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { LinkButton } from '@/components/ui/LinkButton'
import { TextField } from '@/components/ui/TextField'
import { formatTime } from '@/utils/time'
import type { PasswordStep, Tr } from './temporaryPassword'

// The sign-in page's second step for a temporary password: the person's own password, typed twice, sent with the
// temporary one from the first step. The page draws it in place of the email and password fields.

interface Props {
  tr: Tr
  step: PasswordStep
  newPassword: string
  confirm: string
  onChangeNew: (value: string) => void
  onChangeConfirm: (value: string) => void
  onBack: () => void
  busy: boolean
  error: string | null
}

export function NewPasswordStep({ tr, step, newPassword, confirm, onChangeNew, onChangeConfirm, onBack, busy, error }: Props) {
  return (
    <div className="space-y-3" data-testid="login-new-password-step">
      <p className="text-sm text-fg-neutral-muted">{tr('login.newPassword.intro', 'This is a temporary password. Choose your own to finish signing in.')}</p>
      <p className="text-xs text-fg-neutral-subtle" data-testid="login-new-password-expiry">
        {step.expiresAt
          ? tr('login.newPassword.until', 'The temporary password signs in until {{time}}.', { time: formatTime(step.expiresAt) })
          : tr('login.newPassword.noLimit', 'The temporary password has no time limit.')}
      </p>
      <Field label={tr('login.newPassword.new', 'New password')}>
        {(ids) => (
          <TextField {...ids} size="large" className="w-full" type="password" value={newPassword} onChange={(e) => onChangeNew(e.target.value)}
            autoComplete="new-password" autoFocus data-testid="login-new-password" />
        )}
      </Field>
      <p className="text-xs text-fg-neutral-subtle">{tr('login.newPassword.hint', 'At least {{n}} characters.', { n: step.minLength })}</p>
      <Field label={tr('login.newPassword.confirm', 'Confirm new password')}>
        {(ids) => (
          <TextField {...ids} size="large" className="w-full" type="password" value={confirm} onChange={(e) => onChangeConfirm(e.target.value)}
            autoComplete="new-password" data-testid="login-new-password-confirm" />
        )}
      </Field>
      {error && (
        <Callout tone="critical" aria-live="polite" data-testid="login-new-password-error">
          {error}
        </Callout>
      )}
      <ActionButton type="submit" variant="brandSolid" size="large" loading={busy} disabled={busy || !newPassword || !confirm} className="w-full" data-testid="login-new-password-submit">
        {tr('login.newPassword.submit', 'Sign in with the new password')}
      </ActionButton>
      <LinkButton tone="neutral" size="sm" onClick={onBack} disabled={busy} className="inline-flex min-h-6 items-center" data-testid="login-new-password-back">
        {tr('login.newPassword.back', 'Back')}
      </LinkButton>
    </div>
  )
}
