import { Badge } from '@/components/ui/Badge'
import { GitBranch } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

import type { ArgoManaged } from './gitops'

// ArgoBadge names the Argo CD Application that manages the object and links
// to it when the chart knows the Argo CD UI (gitops.argocd.url).
export function ArgoBadge({ argo, url, blocked }: { argo: ArgoManaged | null; url: string | null; blocked: boolean }) {
  const { t } = useTranslation()
  if (!argo) return null
  const label = t('common.gitops.managedBy', { app: argo.app, defaultValue: 'Argo CD · {{app}}' })
  const hint = blocked
    ? t('common.gitops.blocked', { defaultValue: 'Managed by Argo CD. Change it in Git. Writes from the console are refused.' })
    : t('common.gitops.warn', { defaultValue: 'Managed by Argo CD. A change made here is reverted on the next sync. Change it in Git.' })
  const badge = (
    <Badge tone="warning" href={url || undefined} title={hint} data-testid="argo-badge" wrap className="mt-1.5 gap-1.5" icon={<GitBranch />}>
      <span className="min-w-0">{label}</span>
    </Badge>
  )
  // In block mode the write buttons are gone; say why instead of a tooltip only.
  if (!blocked) return badge
  return (
    <>
      {badge}
      <p className="mt-1 text-xs text-fg-warning-strong/80" data-testid="argo-blocked-hint">{hint}</p>
    </>
  )
}
