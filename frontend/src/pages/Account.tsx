import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { api } from '@/services/api'
import { ChevronDown, KeyRound, Languages, Palette, User } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import ClusterAccessSection from './account/ClusterAccessSection'
import ApiKeysSection from './account/ApiKeysSection'
import OAuthGrantsSection from './account/OAuthGrantsSection'
import { useAccountSectionsReady } from './account/accountReady'
import NodeShellSection from './account/NodeShellSection'
import TimeZoneSection from './account/TimeZoneSection'
import { wrongCurrentPassword } from './account/passwordChange'
import ColorModePicker from '@/components/ColorModePicker'
import { passwordFailureText } from '@/utils/passwordRule'
import { useDismiss } from '@/hooks/useDismiss'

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
  const languageDropdownRef = useRef<HTMLDivElement>(null)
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
  const language = i18n.language?.startsWith('ko') ? 'ko' : 'en'

  const setLanguage = (next: 'en' | 'ko') => {
    if (language === next) return
    void i18n.changeLanguage(next)
  }

  useDismiss(isLanguageDropdownOpen, languageDropdownRef, setIsLanguageDropdownOpen)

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
      setLocalError(tr('account.password.mismatch', 'New passwords do not match.'))
      return
    }
    setLocalError(null)
    changePasswordMutation.mutate()
  }

  return (
    <div className="space-y-6 page-scrolls">
      <div>
        <h1 className="text-2xl font-medium text-ink">{tr('account.title', 'Settings')}</h1>
        <p className="mt-1 text-sm text-slate-400">
          {tr('account.subtitle', 'Manage your profile, password, language, and color mode.')}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6">
        <div className="card">
          <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <div className="callout p-2 block">
                <User className="w-5 h-5 text-slate-400" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-ink">{tr('account.profile.title', 'Profile')}</h2>
                <p className="text-sm text-slate-400">
                  {tr('account.profile.subtitle', 'Signed-in account information')}
                </p>
              </div>
            </div>
            {/* An account created by single sign-on has no password to change. */}
            {me?.auth_source !== 'oidc' && (
              <button
                type="button"
                onClick={() => setPasswordModalOpen(true)}
                className="btn-row"
              >
                {tr('account.password.open', 'Change password')}
              </button>
            )}
          </div>

          <div className="border-t border-hairline pt-4 break-all">
            <div className="text-xs text-slate-400">{tr('account.profile.name', 'Name')}</div>
            <div className="mt-1 text-sm text-ink">{me?.name ?? '-'}</div>
            <div className="mt-3 text-xs text-slate-400">{tr('account.profile.email', 'Email')}</div>
            <div className="mt-1 text-sm text-ink">{me?.email ?? '-'}</div>
            <div className="mt-3 text-xs text-slate-400">{tr('account.profile.team', 'Team')}</div>
            <div className="mt-1 text-sm text-ink">{me?.team ?? '-'}</div>
            <div className="mt-3 text-xs text-slate-400">{tr('account.profile.role', 'Role')}</div>
            <div className="mt-1 text-sm text-ink">{me?.role?.name ?? '-'}</div>
          </div>
        </div>

        {/* these sections and what follows them show together, once the server has answered: nothing moves under the reader */}
        <div className={sectionsReady ? 'contents' : 'hidden'} data-testid="account-sections">
        <ClusterAccessSection me={me} />

        <ApiKeysSection />

        <OAuthGrantsSection />

        <div className="card">
          <div className="flex items-center gap-3 mb-4">
            <div className="callout p-2 block">
              <Languages className="w-5 h-5 text-slate-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-ink">{tr('account.language.title', 'Language')}</h2>
              <p className="text-sm text-slate-400">
                {tr('account.language.subtitle', 'Choose the display language.')}
              </p>
            </div>
          </div>

          <div className="relative w-full max-w-xs" ref={languageDropdownRef}>
            <button
              type="button"
              data-testid="language-toggle"
              onClick={() => setIsLanguageDropdownOpen((prev) => !prev)}
              className="btn btn-secondary flex w-full items-center justify-between"
              aria-haspopup="listbox"
              aria-expanded={isLanguageDropdownOpen}
            >
              <span>
                {language === 'ko'
                  ? tr('account.language.korean', 'Korean')
                  : tr('account.language.english', 'English')}
              </span>
              <ChevronDown
                className={`h-4 w-4 text-slate-400 transition-transform motion-reduce:transition-none ${
                  isLanguageDropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
            {isLanguageDropdownOpen && (
              <div className="menu absolute z-20 mt-2 w-full">
                <button
                  type="button"
                  data-testid="language-en"
                  onClick={() => {
                    setLanguage('en')
                    setIsLanguageDropdownOpen(false)
                  }}
                  className={`menu-item justify-between ${language === 'en' ? 'font-bold' : ''}`}
                >
                  {tr('account.language.english', 'English')}
                </button>
                <button
                  type="button"
                  data-testid="language-ko"
                  onClick={() => {
                    setLanguage('ko')
                    setIsLanguageDropdownOpen(false)
                  }}
                  className={`menu-item justify-between ${language === 'ko' ? 'font-bold' : ''}`}
                >
                  {tr('account.language.korean', 'Korean')}
                </button>
              </div>
            )}
          </div>
          <p className="mt-3 text-xs text-slate-400">
            {tr('account.language.hint', 'Changes apply immediately.')}
          </p>
        </div>

        <div className="card">
          <div className="flex items-center gap-3 mb-4">
            <div className="callout p-2 block">
              <Palette className="w-5 h-5 text-slate-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-ink">{tr('account.colorMode.title', 'Color mode')}</h2>
              <p className="text-sm text-slate-400">
                {tr('account.colorMode.subtitle', 'Choose the console colors. The choice is kept in this browser.')}
              </p>
            </div>
          </div>

          <ColorModePicker />
        </div>

        <TimeZoneSection />

        <NodeShellSection ready={sectionsReady} />
        </div>
      </div>

      {passwordModalOpen && (
        <ModalFrame
          size="md"
          icon={
            <div className="callout p-2 shrink-0 block">
              <KeyRound className="w-5 h-5 text-slate-400" />
            </div>
          }
          title={tr('account.password.title', 'Change password')}
          subtitle={tr('account.password.subtitle', 'Verify your current password')}
          onClose={closePasswordModal}
          testId="password-dialog"
          footer={
            <>
              <button type="button" onClick={closePasswordModal} className={modalButton.cancel}>
                {tr('account.password.cancel', 'Cancel')}
              </button>
              <button type="submit" form="password-change-form" disabled={isBusy} className={modalButton.primary}>
                {isBusy
                  ? tr('account.password.updating', 'Updating...')
                  : tr('account.password.submit', 'Update password')}
              </button>
            </>
          }
        >
            {success && (
              <div className="callout callout-positive mb-4 block">
                {success}
              </div>
            )}

            {(localError || (changePasswordMutation.isError && !currentRefused)) && (
              <div role="alert" data-testid="password-error" className="callout callout-critical mb-4 break-words block">
                {localError ?? tr('account.password.failed', 'Password not changed: {{reason}}', { reason: passwordFailureText(changePasswordMutation.error, tr) })}
              </div>
            )}

            <form id="password-change-form" onSubmit={onSubmit} className="space-y-4">
              <div>
                <label className="field-label">
                  {tr('account.password.current', 'Current password')}
                </label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="field w-full"
                  placeholder="••••••••"
                  autoComplete="current-password"
                  aria-invalid={currentRefused || undefined}
                  aria-describedby={currentRefused ? 'password-current-error' : undefined}
                />
                {currentRefused && (
                  <p id="password-current-error" role="alert" data-testid="password-current-error" className="mt-1 text-[11px] text-notice-text-failed">
                    {tr('account.password.wrongCurrent', 'The current password is wrong.')}
                  </p>
                )}
              </div>

              <div>
                <label className="field-label">
                  {tr('account.password.new', 'New password')}
                </label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="field w-full"
                  placeholder={tr('account.password.minLength', 'At least 4 characters')}
                  autoComplete="new-password"
                />
              </div>

              <div>
                <label className="field-label">
                  {tr('account.password.confirm', 'Confirm new password')}
                </label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="field w-full"
                  placeholder={tr('account.password.confirmPlaceholder', 'Type again')}
                  autoComplete="new-password"
                />
              </div>

            </form>
        </ModalFrame>
      )}
    </div>
  )
}
