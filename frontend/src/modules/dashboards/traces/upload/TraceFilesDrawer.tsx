import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { FileJson } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import '../../strings'
import TraceFiles from './TraceFiles'
import { filesOpen, withoutFiles } from './filesParam'

// The trace-file window over any screen while the module is on: ?traceFiles=1. Its code is fetched only when an address names it.
export default function TraceFilesDrawer() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  if (!filesOpen(location.search)) return null
  const close = () => navigate({ pathname: location.pathname, search: withoutFiles(location.search), hash: location.hash })
  return (
    <Dialog
      title={t('dashboards.traces.files.title')}
      icon={<FileJson aria-hidden className="h-5 w-5" />}
      size="lg"
      body="scroll"
      onClose={close}
      footer={<ActionButton size="small" className="hit-area-40" onClick={close} data-testid="trace-files-close">{t('dashboards.traces.close')}</ActionButton>}
      testId="trace-files-drawer"
    >
      <TraceFiles />
    </Dialog>
  )
}
