import { useState } from 'react'
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { changedByOther } from '@/components/alertEngine/model'
import { routeFormOf, routeOf, type RouteForm } from '@/components/alertEngine/notifyModel'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { alertNotifyApi, type ContactPoint, type Policy } from '@/services/api/alertEngine'
import { failureText } from '@/utils/failureText'
import RouteFields from './RouteFields'

type Save = UseMutationResult<Policy, Error, { tree: Parameters<typeof alertNotifyApi.putPolicy>[0]; version: number }>

function PolicyForm({ policy, contacts, save }: { policy: Policy; contacts: ContactPoint[]; save: Save }) {
  const { t } = useTranslation()
  // the version the form was made from: a save over another person's change is refused, not merged
  const [base] = useState(policy.version)
  const [root, setRoot] = useState<RouteForm>(() => routeFormOf(policy.tree))
  const [bad, setBad] = useState('')
  // the Watchdog's and an Alertmanager take no policy
  const takes = contacts.filter((c) => !c.watchdog && c.kind !== 'alertmanager')
  // what was said of a save belongs to the form it was made from and to the form its answer made
  const error = save.variables?.version === base ? save.error : null
  const saved = save.data?.version === base
  const press = () => {
    const made = routeOf(root)
    if ('bad' in made) return setBad(made.bad)
    setBad('')
    save.mutate({ tree: made.route, version: base })
  }
  return (
    <Card fill>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <RouteFields route={root} contacts={takes} root onChange={(r) => { setRoot(r); setBad(''); save.reset() }} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 px-4 py-3">
        {bad && <p role="alert" className="text-sm text-fg-critical">{t('alertEngine.policy.badMatcher', { line: bad })}</p>}
        {error && <p role="alert" className="text-sm text-fg-critical break-words" data-testid="engine-policy-failed">{t('common.failed.save', { defaultValue: 'Not saved: {{reason}}', reason: failureText(error) })}{changedByOther(error) ? `. ${t('alertEngine.policy.changed')}` : ''}</p>}
        {saved && <p role="status" className="text-sm text-fg-neutral-muted">{t('alertEngine.policy.saved')}</p>}
        <ActionButton variant="brandSolid" size="small" loading={save.isPending} disabled={!root.contactPoint} onClick={press} autoFocus={saved} data-testid="engine-policy-save">{t('alertEngine.save')}</ActionButton>
      </div>
    </Card>
  )
}

// The routing tree of the whole install (admin.alerting.manage), read as Alertmanager reads its own.
export default function PoliciesTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  // kept here: a save gives the policy a new version, which makes the form anew, and what was said must stay
  const save: Save = useMutation({
    mutationFn: ({ tree, version }) => alertNotifyApi.putPolicy(tree, version),
    onSuccess: (stored) => queryClient.setQueryData(['alert-engine', 'policy'], stored),
  })
  const policy = useQuery({ queryKey: ['alert-engine', 'policy'], queryFn: alertNotifyApi.policy, retry: false, refetchOnWindowFocus: false })
  const contacts = useQuery({ queryKey: ['alert-engine', 'contacts'], queryFn: alertNotifyApi.contactPoints, retry: false })
  const failed = policy.error ?? contacts.error
  if (failed) return <p role="alert" className="text-sm text-fg-critical">{t('alertEngine.readFailed', { reason: failureText(failed) })}</p>
  if (!policy.data || !contacts.data) return <LoadingSection size={24} label={t('common.loading', { defaultValue: 'Loading…' })} />
  return (
    <>
      <p className="shrink-0 text-xs text-fg-neutral-muted">{t('alertEngine.policy.about')}</p>
      {!policy.data.tree?.contact_point && <Callout tone="warning" className="shrink-0" data-testid="engine-policy-none">{t(contacts.data.items.some((c) => c.kind === 'alertmanager' && !c.watchdog) ? 'alertEngine.policy.noneButAlertmanager' : 'alertEngine.policy.none')}</Callout>}
      {/* keyed by the version: Refresh after another person's change starts the form from theirs */}
      <PolicyForm key={policy.data.version} policy={policy.data} contacts={contacts.data.items} save={save} />
    </>
  )
}
