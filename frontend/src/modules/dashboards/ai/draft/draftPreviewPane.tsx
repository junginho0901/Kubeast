import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { ChevronDown, ChevronRight } from '@/components/ui/icons'
import { DashboardView } from '../../DashboardViewPage'
import type { DashboardEnvelope } from '../../model'

// The picture of the draft a waiting card holds. Folding only hides it, at its own width: the panels stay as they are, so
// opening it again reads nothing, and a panel that was not yet on the screen is not read while folded.
export default function DraftPreviewPane({ envelope }: { envelope: DashboardEnvelope }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <ActionButton variant="ghost" size="small" className="w-fit" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)} data-testid="ai-draft-picture-toggle">
        {open ? <ChevronDown aria-hidden className="h-4 w-4" /> : <ChevronRight aria-hidden className="h-4 w-4" />}
        {t('dashboards.ai.draft.picture')}
      </ActionButton>
      <div id={id} role="region" aria-label={t('dashboards.ai.draft.picture')} className={open ? undefined : 'invisible h-0 overflow-hidden'}>
        <DashboardView envelope={envelope} preview embedded />
      </div>
    </div>
  )
}
