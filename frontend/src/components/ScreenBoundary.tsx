import { Component, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import PanelFrame from '@/components/ui/PanelFrame'
import { failureText } from '@/utils/failureText'
import { useResourceDetail } from './ResourceDetailContext'

type Place = 'screen' | 'drawer' | 'chat' | 'dock'

const SAID: Record<Place, { key: string; defaultValue: string }> = {
  screen: { key: 'layout.screenFailed', defaultValue: 'This screen could not be drawn. Reload the page.' },
  drawer: { key: 'layout.detailsFailed', defaultValue: 'These details could not be drawn. Reload the page.' },
  chat: { key: 'floatingChat.failed', defaultValue: 'AI Chat could not be drawn. Reload the page.' },
  dock: { key: 'layout.dockFailed', defaultValue: 'This window could not be drawn. Reload the page.' },
}

// What a screen, the detail drawer, the floating chat or a Dock window that threw while drawing shows in its place: a
// line, the error's message and Retry, which draws it again (none with noRetry); all but the screen's also Close (the
// drawer's closes the object, the chat's puts the line away until another address, a Dock window's calls onClose). The
// header, the sidebar and the screen under them stay.
function Failure({ place, error, onRetry, onDismiss, onClose }: { place: Place; error: unknown; onRetry?: () => void; onDismiss: () => void; onClose?: () => void }) {
  const { t } = useTranslation()
  const { close } = useResourceDetail()
  const said = SAID[place]
  const closer = place === 'drawer' ? close : place === 'chat' ? onDismiss : place === 'dock' ? onClose : null
  const body = (
    <>
      <p className="text-sm text-fg-neutral">{t(said.key, { defaultValue: said.defaultValue })}</p>
      <p className="mt-1 text-sm text-fg-neutral-muted break-words" data-testid="screen-boundary-reason">{failureText(error)}</p>
      <div className="mt-3 flex gap-2">
        {onRetry && <ActionButton size="xsmall" onClick={onRetry}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>}
        {closer && (
          <ActionButton size="xsmall" onClick={closer}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
        )}
      </div>
    </>
  )
  if (place === 'drawer') {
    return (
      <PanelFrame place="side" role="alert" data-testid="screen-boundary-drawer" className="z-50 p-6">
        {body}
      </PanelFrame>
    )
  }
  if (place === 'dock') {
    return (
      <div role="alert" data-testid="screen-boundary-dock" className="h-full min-h-0 overflow-auto p-4">
        {body}
      </div>
    )
  }
  if (place === 'chat') {
    return (
      <PanelFrame place="float" role="alert" data-testid="screen-boundary-chat" className="p-4">
        {body}
      </PanelFrame>
    )
  }
  return (
    <Card role="alert" data-testid="screen-boundary" padding="none" className="p-4">
      {body}
    </Card>
  )
}

// Holds an error a screen (Layout's route outlet), the detail drawer, the floating chat or a Dock window throws while
// drawing to its own place, where React would otherwise take the whole console off the page. `at` is the address (a Dock
// window's number): another one draws the children again, as Retry does. With no error it draws its children alone.
export default class ScreenBoundary extends Component<
  { at: string; place: Place; children: ReactNode; noRetry?: boolean; onFail?: () => void; onClose?: () => void },
  { error: unknown; failed: boolean; dismissed: boolean }
> {
  state = { error: null as unknown, failed: false, dismissed: false }

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true, dismissed: false }
  }

  componentDidCatch() {
    this.props.onFail?.()
  }

  componentDidUpdate(before: { at: string }) {
    if (this.state.failed && before.at !== this.props.at) this.setState({ error: null, failed: false, dismissed: false })
  }

  render() {
    if (!this.state.failed) return this.props.children
    if (this.state.dismissed) return null
    return (
      <Failure
        place={this.props.place}
        error={this.state.error}
        onRetry={this.props.noRetry ? undefined : () => this.setState({ error: null, failed: false, dismissed: false })}
        onDismiss={() => this.setState({ dismissed: true })}
        onClose={this.props.onClose}
      />
    )
  }
}
