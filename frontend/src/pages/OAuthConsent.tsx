import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2, ShieldCheck } from 'lucide-react'

import { ActionFailure } from '@/components/ActionFailure'
import CustomDropdown from '@/components/CustomDropdown'
import { api } from '@/services/api'
import { failureText } from '@/utils/failureText'
import NotFound from './NotFound'
import { requestOf, safeAddress } from './oauthConsentRequest'

// The page an AI agent's sign-in lands on (chart mcp.oauth.enabled): who asks, where the browser goes back to, and what
// this person hands over. Only a signed-in person reaches it (RequireAuth). The choice is the person's: a few clusters,
// a role ceiling no higher than their own, an expiry. Nothing is preselected that gives access.

const READ = 'Read'

export default function OAuthConsent() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const req = useMemo(() => requestOf(window.location.search), [])
  const mcp = useQuery({ queryKey: ['ai', 'mcp-config'], queryFn: api.getMCPConfig, staleTime: 60_000 })
  const on = !!mcp.data?.oauth
  const info = useQuery({
    queryKey: ['oauth', 'consent-info', req],
    queryFn: () => api.getOAuthConsentInfo(req),
    enabled: on,
    retry: false,
  })

  const [selected, setSelected] = useState<string[]>([])
  const [ceiling, setCeiling] = useState(READ)
  const [daysText, setDaysText] = useState('30')
  const [leaving, setLeaving] = useState(false)

  const days = /^\d+$/.test(daysText.trim()) ? Number(daysText.trim()) : NaN
  const maxDays = info.data?.max_days ?? 30
  const daysOk = Number.isInteger(days) && days >= 1 && days <= maxDays

  const decide = useMutation({
    mutationFn: async (decision: 'allow' | 'deny') => {
      const to = await api.sendOAuthConsent(
        req,
        decision === 'allow' ? { decision, cluster_ids: selected, role_ceiling: ceiling, expires_in_days: days } : { decision },
      )
      const address = safeAddress(to)
      if (!address) throw new Error(tr('oauth.consent.badReturn', 'The return address is not one this page goes to.'))
      return address
    },
    onSuccess: (address) => {
      setLeaving(true)
      window.location.assign(address)
    },
  })

  if (mcp.isPending) return <Shell><Loader2 className="h-5 w-5 animate-spin text-slate-400" /></Shell>
  if (mcp.isError) return <Shell><p className="text-sm text-slate-400" data-testid="oauth-consent-config-failed">{tr('oauth.consent.configFailed', 'Could not read whether agents can sign in: {{reason}}', { reason: failureText(mcp.error) })}</p></Shell>
  // Not on: there is no such page
  if (!on) return <NotFound />

  if (info.isPending) return <Shell><Loader2 className="h-5 w-5 animate-spin text-slate-400" /></Shell>
  if (info.isError || !info.data) {
    return (
      <Shell>
        <p className="text-sm text-slate-300" role="alert" data-testid="oauth-consent-invalid">
          {tr('oauth.consent.invalid', 'This sign-in request is not valid. Start it again from the agent.')}
        </p>
      </Shell>
    )
  }

  const d = info.data
  const canWrite = d.max_role_ceiling === 'Write' && d.scope.includes('mcp:write')
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const busy = decide.isPending || leaving

  return (
    <Shell>
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-slate-700/50 p-2"><ShieldCheck className="h-5 w-5 text-slate-300" /></div>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-ink [overflow-wrap:anywhere]" data-testid="oauth-consent-title">
            {tr('oauth.consent.title', 'Let {{name}} use Kubeast as you?', { name: d.client_name })}
          </h1>
          <p className="mt-1 text-sm text-slate-400" data-testid="oauth-consent-host">
            {tr('oauth.consent.returnsTo', 'After you choose, your browser goes back to {{host}}.', { host: d.redirect_host })}
          </p>
          {d.redirect_loopback && (
            <p className="mt-1 text-xs text-amber-300" data-testid="oauth-consent-loopback">
              {tr('oauth.consent.loopback', 'This is a program on the computer you are using. Allow it only if you just started it yourself.')}
            </p>
          )}
        </div>
      </div>

      <p className="mt-4 text-sm text-slate-400">
        {tr('oauth.consent.body', 'It gets an access token that works at the MCP address only, on the clusters you pick and with your permissions or less, and every call is audited under your name. You can take this back on your account page.')}
      </p>

      <fieldset className="mt-4" disabled={busy}>
        <legend className="text-xs text-slate-400">{tr('oauth.consent.clusters', 'Clusters it may reach (pick at least one)')}</legend>
        {d.cluster_ids.length === 0 ? (
          <p className="mt-1 text-sm text-slate-400" data-testid="oauth-consent-no-clusters">{tr('oauth.consent.noClusters', 'You have no cluster to hand over.')}</p>
        ) : (
          <div className="mt-1 space-y-1" data-testid="oauth-consent-clusters" data-list-bounded="clusters one person holds a grant on">
            {d.cluster_ids.map((id) => (
              <label key={id} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={selected.includes(id)} onChange={() => toggle(id)} data-testid={`oauth-consent-cluster-${id}`} />
                <span className="break-all">{id}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="block text-xs text-slate-400">
          {tr('oauth.consent.ceiling', 'Most it may do')}
          <CustomDropdown
            className="mt-1"
            wrap
            placement="auto"
            testId="oauth-consent-ceiling"
            ariaLabel={tr('oauth.consent.ceiling', 'Most it may do')}
            value={ceiling}
            onChange={setCeiling}
            disabled={busy}
            options={[{ value: 'Read', label: tr('oauth.consent.read', 'Read only') }, ...(canWrite ? [{ value: 'Write', label: tr('oauth.consent.write', 'Read and change') }] : [])]}
          />
        </div>
        <label className="block text-xs text-slate-400">
          {tr('oauth.consent.days', 'Allowed for (days, up to {{max}})', { max: maxDays })}
          <input className="mt-1 w-full h-10 rounded-lg border border-control bg-slate-900 px-3 text-sm text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500" inputMode="numeric" value={daysText} onChange={(e) => setDaysText(e.target.value)} disabled={busy} data-testid="oauth-consent-days" />
        </label>
      </div>

      <ActionFailure error={decide.error} action="change" testId="oauth-consent-error" className="mt-3 text-xs" />

      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn" disabled={busy} onClick={() => decide.mutate('deny')} data-testid="oauth-consent-deny">
          {tr('oauth.consent.deny', 'Deny')}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || selected.length === 0 || !daysOk} onClick={() => decide.mutate('allow')} data-testid="oauth-consent-allow">
          {busy && <Loader2 className="mr-1 inline h-4 w-4 animate-spin" />}
          {tr('oauth.consent.allow', 'Allow')}
        </button>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-8" data-testid="oauth-consent">
      <div className="card w-full max-w-lg">{children}</div>
    </div>
  )
}
