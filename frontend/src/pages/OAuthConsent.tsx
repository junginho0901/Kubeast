import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from '@/components/ui/icons'

import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { IdentityConfirm } from '@/components/IdentityConfirm'
import { afterRefusal, keepForReauth, keepReauthReturn, takeKept, type RecentSignInRefusal } from '@/services/identityConfirm'
import { heldPerson } from '@/services/personStorage'
import { Checkbox } from '@/components/ui/Checkbox'
import { Field } from '@/components/ui/Field'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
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
  const [asking, setAsking] = useState<RecentSignInRefusal | null>(null)
  // back from the identity provider: what was chosen for this same request
  useEffect(() => {
    const kept = takeKept(heldPerson(), `consent:${req.client_id}`)
    if (!kept) return
    setSelected(Array.isArray(kept.selected) ? kept.selected.map(String) : [])
    setCeiling(kept.ceiling === 'Write' ? 'Write' : READ)
    setDaysText(String(kept.daysText ?? '30'))
  }, [req])

  const days = /^\d+$/.test(daysText.trim()) ? Number(daysText.trim()) : NaN
  const maxDays = info.data?.max_days ?? 30
  const daysOk = Number.isInteger(days) && days >= 1 && days <= maxDays

  const decide = useMutation({
    mutationFn: async ({ decision }: { decision: 'allow' | 'deny'; sentAgain?: boolean }) => {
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
    onError: (err, { sentAgain }) => setAsking(afterRefusal(err, !!sentAgain)),
  })

  if (mcp.isPending) return <Shell><ProgressCircle size={24} label={tr('common.loading', 'Loading…')} /></Shell>
  if (mcp.isError) return <Shell><p className="text-sm text-fg-neutral-muted" data-testid="oauth-consent-config-failed">{tr('oauth.consent.configFailed', 'Could not read whether agents can sign in: {{reason}}', { reason: failureText(mcp.error) })}</p></Shell>
  // Not on: there is no such page
  if (!on) return <NotFound />

  if (info.isPending) return <Shell><ProgressCircle size={24} label={tr('common.loading', 'Loading…')} /></Shell>
  if (info.isError || !info.data) {
    return (
      <Shell>
        <p className="text-sm text-fg-neutral" role="alert" data-testid="oauth-consent-invalid">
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
        <div className="rounded-lg bg-bg-neutral-weak/50 p-2"><ShieldCheck className="h-5 w-5 text-fg-neutral-muted" /></div>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-fg-neutral [overflow-wrap:anywhere]" data-testid="oauth-consent-title">
            {tr('oauth.consent.title', 'Let {{name}} use Kubeast as you?', { name: d.client_name })}
          </h1>
          <p className="mt-1 text-sm text-fg-neutral-muted" data-testid="oauth-consent-host">
            {tr('oauth.consent.returnsTo', 'After you choose, your browser goes back to {{host}}.', { host: d.redirect_host })}
          </p>
          {d.redirect_loopback && (
            <p className="mt-1 text-xs text-fg-warning-contrast" data-testid="oauth-consent-loopback">
              {tr('oauth.consent.loopback', 'This is a program on the computer you are using. Allow it only if you just started it yourself.')}
            </p>
          )}
        </div>
      </div>

      <p className="mt-4 text-sm text-fg-neutral-muted">
        {tr('oauth.consent.body', 'It gets an access token that works at the MCP address only, on the clusters you pick and with your permissions or less, and every call is audited under your name. You can take this back on your account page.')}
      </p>

      <fieldset className="mt-4" disabled={busy}>
        <legend className="text-xs text-fg-neutral-muted">{tr('oauth.consent.clusters', 'Clusters it may reach (pick at least one)')}</legend>
        {d.cluster_ids.length === 0 ? (
          <p className="mt-1 text-sm text-fg-neutral-muted" data-testid="oauth-consent-no-clusters">{tr('oauth.consent.noClusters', 'You have no cluster to hand over.')}</p>
        ) : (
          <div className="mt-1 space-y-1" data-testid="oauth-consent-clusters" data-list-bounded="clusters one person holds a grant on">
            {d.cluster_ids.map((id) => (
              <Checkbox
                key={id}
                checked={selected.includes(id)}
                onCheckedChange={() => toggle(id)}
                data-testid={`oauth-consent-cluster-${id}`}
                label={<span className="break-all">{id}</span>}
              />
            ))}
          </div>
        )}
      </fieldset>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Select
          label={tr('oauth.consent.ceiling', 'Most it may do')}
          wrap
          placement="auto"
          testId="oauth-consent-ceiling"
          ariaLabel={tr('oauth.consent.ceiling', 'Most it may do')}
          value={ceiling}
          onChange={setCeiling}
          disabled={busy}
          options={[{ value: 'Read', label: tr('oauth.consent.read', 'Read only') }, ...(canWrite ? [{ value: 'Write', label: tr('oauth.consent.write', 'Read and change') }] : [])]}
        />
        <Field label={tr('oauth.consent.days', 'Allowed for (days, up to {{max}})', { max: maxDays })}>
          {(ids) => <TextField {...ids} className="w-full" inputMode="numeric" value={daysText} onChange={(e) => setDaysText(e.target.value)} disabled={busy} data-testid="oauth-consent-days" />}
        </Field>
      </div>

      {asking && (
        <IdentityConfirm
          refusal={asking}
          onClose={() => setAsking(null)}
          onConfirmed={() => { setAsking(null); decide.mutate({ decision: 'allow', sentAgain: true }) }}
          onLeave={() => {
            keepForReauth(heldPerson(), `consent:${req.client_id}`, { selected, ceiling, daysText })
            keepReauthReturn(window.location.pathname + window.location.search)
          }}
        />
      )}

      <ActionFailure error={asking ? null : decide.error} action="change" testId="oauth-consent-error" className="mt-3 text-xs" />

      <div className="mt-5 flex justify-end gap-2">
        <ActionButton disabled={busy} onClick={() => decide.mutate({ decision: 'deny' })} data-testid="oauth-consent-deny">
          {tr('oauth.consent.deny', 'Deny')}
        </ActionButton>
        <ActionButton variant="brandSolid" loading={busy} disabled={busy || selected.length === 0 || !daysOk} onClick={() => decide.mutate({ decision: 'allow' })} data-testid="oauth-consent-allow">
          {tr('oauth.consent.allow', 'Allow')}
        </ActionButton>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--ui-page)] px-4 py-8" data-testid="oauth-consent">
      <Card className="w-full max-w-lg">{children}</Card>
    </div>
  )
}
