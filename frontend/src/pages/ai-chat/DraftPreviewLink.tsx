import { LinkActionButton } from '@/components/ui/ActionButton'
import { ExternalLink } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

import { usePermission } from '@/hooks/usePermission'
import { useModulesOn } from '@/modules/useModulesOn'
import { previewPath, previewShown } from '@/utils/draftPreview'

// "Preview" on the approval card of a dashboard the AI drafted: opens the draft, not saved, in a new window before the
// person approves it. A card of any other tool never draws this component, so the module list and the grant are read for
// the dashboards builder's card alone.
export function DraftPreviewLink({ approvalId, tool, status, cluster }: { approvalId: string; tool: string; status: string; cluster: string }) {
  const { t } = useTranslation()
  const modules = useModulesOn()
  const { has } = usePermission()
  if (!previewShown(tool, status, modules, has, cluster)) return null
  return (
    <LinkActionButton
      size="xsmall"
      href={previewPath(approvalId)}
      target="_blank"
      rel="noopener noreferrer"
      title={t('aiChat.approval.previewHint', 'Open the draft as a dashboard that is not saved, before you approve it.')}
      data-testid="approval-preview"
      prefixIcon={<ExternalLink aria-hidden className="h-3.5 w-3.5" />}
    >
      {t('aiChat.approval.preview', 'Preview')}
    </LinkActionButton>
  )
}
