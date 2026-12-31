import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { api } from '@/services/api'
import { ChevronDown, KeyRound, Languages, Palette, User } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SectionHead } from '@/components/ui/SectionHead'
import { TextField } from '@/components/ui/TextField'
import ClusterAccessSection from './account/ClusterAccessSection'
import ApiKeysSection from './account/ApiKeysSection'
import OAuthGrantsSection from './account/OAuthGrantsSection'
import { useAccountSectionsReady } from './account/accountReady'
import NodeShellSection from './account/NodeShellSection'
import TimeZoneSection from './account/TimeZoneSection'
import { changedMeanwhile, confirmClosed, triesLeft, wrongCurrentPassword } from './account/passwordChange'
import ColorModePicker from '@/components/ColorModePicker'
import { passwordFailureText } from '@/utils/passwordRule'
import { formatTime } from '@/utils/time'
import { Divider } from '@/components/ui/Divider'

export default function Account() {
  const queryClient = useQueryClient()
  const { t, i18n } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 30000, retry: false })

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [passwordModalOpen, setPasswordModalOpen] = useState(false)
  const [isLanguageDropdownOpen, setIsLanguageDropdownOpen] = useState(false)
  const languageToggleRef = useRef<HTMLButtonElement>(null)
  const sectionsReady = useAccountSectionsReady()

  const changePasswordMutation = useMutation({
    mutationFn: () => api.changePassword({ current_password: currentPassword, new_password: newPassword }),
    onSuccess: () => {
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setLocalError(null)
      setSuccess(tr('account.password.changed', 'Password updated.'))
      queryClient.invalidateQueries({ queryKey: ['me'] })
    },
    onError: () => {
      setSuccess(null)
    },
  })

  const isBusy = changePasswordMutation.isPending
  const currentRefused = wrongCurrentPassword(changePasswordMutation.error)
  const left = triesLeft(changePasswordMutation.error)
  const closed = confirmClosed(changePasswordMutation.error)
  const failureReason = () => {
    if (changedMeanwhile(changePasswordMutation.error)) return tr('account.password.changedMeanwhile', 'The account changed in the meantime, so nothing was saved. Try again.')
    if (!closed) return passwordFailureText(changePasswordMutation.error, tr)
    const until = tr('account.password.confirmClosed', 'Too many wrong passwords. The current password is not checked until {{time}}.', { time: formatTime(closed.retryAt) })
    return closed.reopensBySignIn
      ? `${until} ${tr('account.password.confirmReopen', 'To open it now, log out and sign in with your password.')}`
      : until
  }
  const language = i18n.language?.startsWith('ko') ? 'ko' : 'en'

  const setLanguage = (next: 'en' | 'ko') => {
    if (language === next) return
    void i18n.changeLanguage(next)
  }

  const closePasswordModal = () => {
    setPasswordModalOpen(false)
    setLocalError(null)
    setSuccess(null)
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
    changePasswordMutation.reset()
  }

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setSuccess(null)
    if (!currentPassword || !newPassword) {
      changePasswordMutation.reset()
      setLocalError(tr('account.password.required', 'Enter current and new passwords.'))
      return
    }
    if (newPassword !== confirmPassword) {
      changePasswordMutation.reset()
      setLocalError(tr('account.password.mismatch', 'The new passwords differ. Type the same one twice.'))
      return
    }
    setLocalError(null)
    changePasswordMutation.mutate()
  }

  return (
    <PageShell className="page-scrolls gap-6">
      <PageHead
        title={tr('account.title', 'Settings')}
        description={tr('account.subtitle', 'Manage your profile, password, language, and color mode.')}
      />

      <div className="grid grid-cols-1 gap-6">
        <Card>
          <div className="flex items-center gap-3 mb-4">
            <Callout className="p-2">
              <User className="w-5 h-5 text-fg-neutral-muted" />
            </Callout>
            <SectionHead
              className="min-w-0 flex-1"
              title={tr('account.profile.title', 'Profile')}
              description={tr('account.profile.subtitle', 'Signed-in account information')}
              // An account created by single sign-on has no password to change.
              actions={me?.auth_source !== 'oidc' && (
                <ActionButton size="xsmall" onClick={() => setPasswordModalOpen(true)}>
                  {tr('account.password.open', 'Change password')}
                </ActionButton>
              )}
            />
          </div>

          <div className="break-all">
            <Divider className="mb-4" />
            <div className="text-xs text-fg-neutral-muted">{tr('account.profile.name', 'Name')}</div>
            <div className="mt-1 text-sm text-fg-neutral">{me?.name ?? '-'}</div>
            <div className="mt-3 text-xs text-fg-neutral-muted">{tr('account.profile.email', 'Email')}</div>
            <div className="mt-1 text-sm text-fg-neutral">{me?.email ?? '-'}</div>
            <div className="mt-3 text-xs text-fg-neutral-muted">{tr('account.profile.team', 'Team')}</div>
            <div className="mt-1 text-sm text-fg-neutral">{me?.team ?? '-'}</div>
            <div className="mt-3 text-xs text-fg-neutral-muted">{tr('account.profile.role', 'Role')}</div>
            <div className="mt-1 text-sm text-fg-neutral">{me?.role?.name ?? '-'}</div>
          </div>
        </Card>

        {/* these sections and what follows them show together, once the server has answered: nothing moves under the reader */}
        <div className={sectionsReady ? 'contents' : 'hidden'} data-testid="account-sections">
        <ClusterAccessSection me={me} />

        <ApiKeysSection />

        <OAuthGrantsSection />

        <Card>
          <div className="mb-4 flex items-center gap-3">
            <Callout className="p-2"><Languages className="h-5 w-5 text-fg-neutral-muted" /></Callout>
            <SectionHead
              title={tr('account.language.title', 'Language')}
              description={tr('account.language.subtitle', 'Choose the display language.')}
            />
          </div>

          <div className="w-full max-w-xs">
            <ActionButton
              ref={languageToggleRef}
              data-testid="language-toggle"
              onClick={() => setIsLanguageDropdownOpen((prev) => !prev)}
              className="w-full justify-between"
              aria-haspopup="menu"
              aria-expanded={isLanguageDropdownOpen}
              suffixIcon={<ChevronDown className={`h-4 w-4 transition-transform motion-reduce:transition-none ${isLanguageDropdownOpen ? 'rotate-180' : ''}`} />}
            >
              <span>
                {language === 'ko'
                  ? tr('account.language.korean', 'Korean')
                  : tr('account.language.english', 'English')}
              </span>
            </ActionButton>
            {isLanguageDropdownOpen && (
              <Menu aria-label={tr('account.language.title', 'Language')} anchorRef={languageToggleRef} onClose={() => setIsLanguageDropdownOpen(false)}>
                <MenuItem testId="language-en" checked={language === 'en'} onSelect={() => setLanguage('en')}>
                  {tr('account.language.english', 'English')}
                </MenuItem>
                <MenuItem testId="language-ko" checked={language === 'ko'} onSelect={() => setLanguage('ko')}>
                  {tr('account.language.korean', 'Korean')}
                </MenuItem>
              </Menu>
            )}
          </div>
          <p className="mt-3 text-xs text-fg-neutral-muted">
            {tr('account.language.hint', 'Changes apply immediately.')}
          </p>
        </Card>

        <Card>
          <div className="mb-4 flex items-center gap-3">
            <Callout className="p-2"><Palette className="h-5 w-5 text-fg-neutral-muted" /></Callout>
            <SectionHead
              title={tr('account.colorMode.title', 'Color mode')}
              description={tr('account.colorMode.subtitle', 'Choose the console colors. The choice is kept in this browser.')}
            />
          </div>

          <ColorModePicker />
        </Card>

        <TimeZoneSection />

        <NodeShellSection ready={sectionsReady} />
        </div>
      </div>

      {passwordModalOpen && (
        <Dialog
          size="md"
          icon={
            <Box padding="sm" className="shrink-0">
              <KeyRound className="w-5 h-5 text-fg-neutral-muted" />
            </Box>
          }
          title={tr('account.password.title', 'Change password')}
          subtitle={tr('account.password.subtitle', 'Verify your current password')}
          onClose={closePasswordModal}
          testId="password-dialog"
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={closePasswordModal}>
                {tr('account.password.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton size="small" variant="brandSolid" type="submit" form="password-change-form" loading={isBusy} disabled={isBusy}>
                {tr('account.password.submit', 'Update password')}
              </ActionButton>
            </>
          }
        >
            {success && (
              <Callout tone="positive" className="mb-4">
                {success}
              </Callout>
            )}

            {(localError || (changePasswordMutation.isError && !currentRefused)) && (
              <Callout tone="critical" role="alert" data-testid="password-error" className="mb-4">
                {localError ?? tr('account.password.failed', 'Password not changed: {{reason}}', { reason: failureReason() })}
              </Callout>
            )}

            <form id="password-change-form" onSubmit={onSubmit} className="space-y-4">
              <Field
                label={tr('account.password.current', 'Current password')}
                hint={currentRefused && (
                  <span role="alert" data-testid="password-current-error" className="text-fg-critical">
                    {tr('account.password.wrongCurrent', 'The current password is wrong.')}
                    {left !== null && ` ${tr('account.password.triesLeft', 'Tries left before you are signed out: {{left}}.', { left })}`}
                  </span>
                )}
              >
                {(ids) => (
                  <TextField
                    {...ids}
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full"
                    placeholder="••••••••"
                    autoComplete="current-password"
                    aria-invalid={currentRefused || undefined}
                  />
                )}
              </Field>

              <Field label={tr('account.password.new', 'New password')}>
                {(ids) => (
                  <TextField
                    {...ids}
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full"
                    placeholder={tr('account.password.minLength', 'At least 4 characters')}
                    autoComplete="new-password"
                  />
                )}
              </Field>

              <Field label={tr('account.password.confirm', 'Confirm new password')}>
                {(ids) => (
                  <TextField
                    {...ids}
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full"
                    placeholder={tr('account.password.confirmPlaceholder', 'Type again')}
                    autoComplete="new-password"
                  />
                )}
              </Field>

            </form>
        </Dialog>
      )}
    </PageShell>
  )
}
