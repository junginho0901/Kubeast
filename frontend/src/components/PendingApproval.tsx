import { Clock, LogOut } from '@/components/ui/icons'
import { useNavigate } from 'react-router-dom'
import { ActionButton } from '@/components/ui/ActionButton'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/services/api'
import { logoutSession } from '@/services/auth'
import { useTranslation } from 'react-i18next'
import { Box } from '@/components/ui/Box'

export default function PendingApproval() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  // Shared with RequireAuth (same key), so this is served from the cache.
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 30000, retry: false })
  const viaSSO = me?.auth_source === 'oidc'
  const { data: oidc } = useQuery({ queryKey: ['oidc-config'], queryFn: api.oidcConfig, staleTime: 60000, retry: false, enabled: viaSSO })

  const handleLogout = () => {
    void logoutSession({ asked: true })
    queryClient.clear()
    navigate('/login', { replace: true })
  }

  return (
    <div className="seed-auth min-h-screen bg-[#020617] flex items-center justify-center">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(37,99,235,0.18),rgba(2,6,23,0))]" />
      </div>

      <div className="relative w-full max-w-md rounded-3xl border border-stroke-neutral-faint bg-bg-layer-basement/40 p-8 shadow-xl backdrop-blur-sm text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-bg-warning-weak border border-stroke-warning-solid/20">
          <Clock className="h-8 w-8 text-fg-warning" />
        </div>

        <h1 className="mt-6 text-screen-title text-white">
          {tr('pending.title', 'Waiting for approval')}
        </h1>

        <p className="mt-3 text-sm text-fg-neutral-muted leading-relaxed">
          {tr('pending.description', 'Your account has been created. An administrator needs to approve your account before you can access the service.')}
        </p>

        <Box padding="none" className="mt-6 px-4 py-3">
          <p className="text-xs text-fg-neutral-muted">
            {viaSSO
              ? oidc?.roles_from_groups
                ? tr('pending.ssoGroupHint', 'You signed in with single sign-on, and your role comes from your groups at the identity provider. Ask an administrator to add you to a group there, then sign out and sign in again.')
                : tr('pending.ssoHint', 'You signed in with single sign-on. Once an administrator assigns your role, sign out and sign in again.')
              : tr('pending.hint', 'Ask your administrator to approve your account.')}
          </p>
        </Box>

        <ActionButton
          size="large"
          onClick={handleLogout}
          className="mt-6"
          prefixIcon={<LogOut className="h-4 w-4" />}
        >
          {tr('pending.logout', 'Sign out')}
        </ActionButton>
      </div>
    </div>
  )
}
