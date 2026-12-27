import { useTranslation } from 'react-i18next'

import { Callout } from '@/components/ui/Callout'
import type { GPUDashboardData } from '@/services/api'

// DRA devices held from pools no ResourceSlice publishes, or that whether they are could not be read.
export function DRAPublicationNotice({ publication }: { publication?: GPUDashboardData['dra_publication'] }) {
  const { t } = useTranslation()
  if (!publication) return null
  const shown = publication.unpublished ?? []
  const more = (publication.total ?? 0) - shown.length
  const pools = shown.map((p) => `${p.driver}/${p.pool}`).join(', ')
  return (
    <Callout tone="warning" data-testid="gpu-dra-publication">
      {publication.not_read
        ? t('gpuDashboardPage.dra.notRead')
        : t('gpuDashboardPage.dra.unpublished', { pools: more > 0 ? `${pools}, ${t('gpuDashboardPage.dra.more', { count: more })}` : pools })}
    </Callout>
  )
}
