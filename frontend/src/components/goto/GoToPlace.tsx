import { Component, Suspense, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { DialogOverlay } from '@/components/ui/Dialog'
import { DialogSurface } from '@/components/ui/DialogSurface'

function Failed({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <DialogOverlay onClose={onClose} label="Go to">
      <DialogSurface role="alertdialog" aria-modal="true" aria-label="Go to" data-testid="goto-failed" className="w-full max-w-md p-4" onClick={(e) => e.stopPropagation()}>
        <p className="text-sm text-fg-neutral">{t('goto.failed')}</p>
        <div className="mt-3 flex justify-end">
          <ActionButton size="small" data-initial-focus="" data-testid="goto-failed-close" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
        </div>
      </DialogSurface>
    </DialogOverlay>
  )
}

// Where the Go to window is drawn: nothing while its code is on the way, a line to close where it could not be read or
// drawn. Nothing above it holds an error, so one thrown here would take the whole console off the page.
export default class GoToPlace extends Component<{ onClose: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) return <Failed onClose={this.props.onClose} />
    return <Suspense fallback={null}>{this.props.children}</Suspense>
  }
}
