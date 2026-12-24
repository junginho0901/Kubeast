import { LinkActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'
import { Flame } from '@/components/ui/icons'

import { useObsSources } from '@/hooks/useObsSources'
import '../strings'
import { signalOn } from '../signals/signalOn'
import { profileHref } from './spanFlame'
import type { TraceSpan } from './traceModel'

// A span's link to the profiles screen, drawn only where the cluster has a profile store (the sources the console already
// holds, nothing asked) and the span names a service and a start; it opens the screen, which reads the profiles itself.
export default function ProfileLink({ span, cluster }: { span: TraceSpan; cluster: string }) {
  const { t } = useTranslation()
  const sources = useObsSources(cluster, { metrics: false })
  const href = profileHref(span, cluster)
  if (!href || !signalOn(sources, 'profiles')) return null
  return (
    <LinkActionButton to={href} size="xsmall" data-testid="span-link-profiles">
      <Flame className="h-3.5 w-3.5" aria-hidden="true" />
      {t('dashboards.links.profiles')}
    </LinkActionButton>
  )
}
