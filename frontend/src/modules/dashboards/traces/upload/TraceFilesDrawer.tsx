import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { FileJson } from 'lucide-react'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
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
    <ModalFrame
      title={t('dashboards.traces.files.title')}
      icon={<FileJson aria-hidden className="h-5 w-5" />}
      size="lg"
      body="scroll"
      onClose={close}
      footer={<button type="button" className={modalButton.primary} onClick={close} data-testid="trace-files-close">{t('dashboards.traces.close')}</button>}
      testId="trace-files-drawer"
    >
      <TraceFiles />
    </ModalFrame>
  )
}
