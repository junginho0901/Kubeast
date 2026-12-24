import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import type { AccessRequest } from '@/services/api/access_requests'

const STATUS_TONE: Record<AccessRequest['status'], Tone> = {
  pending: 'warning',
  approved: 'positive',
  rejected: 'critical',
  cancelled: 'neutral',
  expired: 'neutral',
}

// Status pill for an access request; an ended request also says why.
export default function AccessRequestStatusBadge({ request }: { request: AccessRequest }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const label = tr(`accessRequests.status.${request.status}`, request.status)
  const reason = request.end_reason ? tr(`accessRequests.endReason.${request.end_reason}`, request.end_reason) : ''
  return (
    <Badge
      tone={STATUS_TONE[request.status] ?? STATUS_TONE.expired}
      className="flex-wrap gap-1 whitespace-normal py-0.5"
      data-testid={`access-request-status-${request.id}`}
      title={reason}
    >
      {label}
      {reason && <span className="text-t1">· {reason}</span>}
    </Badge>
  )
}
