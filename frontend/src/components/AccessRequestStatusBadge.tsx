import { useTranslation } from 'react-i18next'

import type { AccessRequest } from '@/services/api/access_requests'

const STATUS_CLASS: Record<AccessRequest['status'], string> = {
  pending: 'badge-warning',
  approved: 'badge-success',
  rejected: 'badge-error',
  cancelled: 'badge-neutral',
  expired: 'badge-neutral',
}

// Status pill for an access request; an ended request also says why.
export default function AccessRequestStatusBadge({ request }: { request: AccessRequest }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const label = tr(`accessRequests.status.${request.status}`, request.status)
  const reason = request.end_reason ? tr(`accessRequests.endReason.${request.end_reason}`, request.end_reason) : ''
  return (
    <span
      className={`badge flex-wrap gap-1 whitespace-normal py-0.5 ${STATUS_CLASS[request.status] ?? STATUS_CLASS.expired}`}
      data-testid={`access-request-status-${request.id}`}
      title={reason}
    >
      {label}
      {reason && <span className="text-[11px]">· {reason}</span>}
    </span>
  )
}
