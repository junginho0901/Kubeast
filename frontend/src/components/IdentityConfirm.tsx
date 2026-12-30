import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { confirmIdentity, handleUnauthorized } from '@/services/auth'
import { confirmFailure, confirmFailureText, REAUTH_LOGIN_HREF, type ConfirmFailure, type RecentSignInRefusal, type Words } from '@/services/identityConfirm'

// The window a refused action opens (403 recent_sign_in_required): the ways the server says can prove it is still the
// person. onConfirmed sends the refused request again; onLeave keeps what was chosen before the page is left for the
// identity provider.

export function IdentityConfirm({ refusal, again, onConfirmed, onClose, onLeave }: {
  refusal: RecentSignInRefusal
  // nothing of the action is there after the trip to the identity provider: the window says to do it again
  again?: boolean
  onConfirmed: () => void
  onClose: () => void
  onLeave: () => void
}) {
  const { t } = useTranslation()
  const tr: Words = (key, fallback, opts) => t(key, { defaultValue: fallback, ...opts }) as string
  const [password, setPassword] = useState('')
  const [failure, setFailure] = useState<ConfirmFailure | null>(null)
  const [busy, setBusy] = useState(false)
  // the server stops taking the password after a closed count or an account that cannot
  const byPassword = refusal.ways.includes('password') && failure?.kind !== 'closed' && failure?.kind !== 'unavailable'
  const byProvider = refusal.ways.includes('oidc')

  const confirm = async () => {
    if (busy || !password) return
    setBusy(true)
    const answer = await confirmIdentity(password)
    setBusy(false)
    if (answer.ok) return onConfirmed()
    const why = confirmFailure(answer.status, answer.body)
    // the server has ended the sign-in: to the sign-in page, which says the session ended
    if (why.kind === 'ended') return handleUnauthorized()
    setPassword('')
    setFailure(why)
  }

  return (
    <Dialog
      size="sm"
      title={tr('identityConfirm.title', 'Confirm it is you')}
      onClose={onClose}
      busy={busy}
      testId="identity-confirm"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy}>
            {tr('identityConfirm.cancel', 'Cancel')}
          </ActionButton>
          {byPassword && (
            <ActionButton size="small" variant="brandSolid" data-testid="identity-confirm-submit" loading={busy} disabled={busy || !password} onClick={() => void confirm()}>
              {tr('identityConfirm.confirm', 'Confirm')}
            </ActionButton>
          )}
        </>
      }
    >
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void confirm() }}>
        {refusal.ways.length === 0 ? (
          <p className="text-sm text-fg-neutral" data-testid="identity-confirm-no-way">
            {refusal.needsNewSignIn
              ? tr('identityConfirm.signInAgain', 'Log out and sign in again, then do this.')
              : tr('identityConfirm.askAdmin', 'Ask an administrator.')}
          </p>
        ) : (
          <p className="text-sm text-fg-neutral-muted">{tr('identityConfirm.body', 'You signed in a while ago. Confirm it is you to go on.')}</p>
        )}
        {byPassword && (
          <Field label={tr('identityConfirm.password', 'Password')}>
            {(ids) => <TextField {...ids} className="w-full" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="identity-confirm-password" />}
          </Field>
        )}
        {failure && (
          <Callout tone="critical" role="alert" data-testid="identity-confirm-error">
            {confirmFailureText(failure, tr)}
          </Callout>
        )}
        {byProvider && (
          <div className="space-y-2">
            <LinkActionButton href={REAUTH_LOGIN_HREF} onClick={onLeave} data-testid="identity-confirm-sso" className="w-full">
              {tr('identityConfirm.sso', 'Continue with single sign-on')}
            </LinkActionButton>
            <p className="text-xs text-fg-neutral-subtle">{tr('identityConfirm.ssoNote', 'You leave this page and come back. Open terminals and logs are cut.')}</p>
            {again && (
              <p className="text-xs text-fg-neutral-subtle" data-testid="identity-confirm-again">{tr('identityConfirm.ssoAgain', 'After you come back, do this again.')}</p>
            )}
          </div>
        )}
      </form>
    </Dialog>
  )
}
