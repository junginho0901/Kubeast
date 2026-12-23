import { useTranslation } from 'react-i18next'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'

// A release's values, manifest or notes that could not be read: the reason, or the refusal, in place of an empty text
// that would read as the release having none. ReleaseDetail tells the floating chat the same (failureFields).
export default function HelmSectionFailure({ section, error }: { section: string; error: unknown }) {
  const { t } = useTranslation()
  const f = classifyReadFailure(error)
  return (
    <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200 break-words" role="alert" data-testid={f.refused ? 'helm-section-refused' : 'helm-section-failed'}>
      {t(f.refused ? 'helmReleaseDetail.section.refused' : 'helmReleaseDetail.section.failed', {
        defaultValue: f.refused ? 'You may not read the {{section}}: {{reason}}' : 'Could not read the {{section}}: {{reason}}',
        section,
        reason: f.reason,
      })}
    </div>
  )
}
