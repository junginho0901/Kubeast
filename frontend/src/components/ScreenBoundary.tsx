import { Component, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { failureText } from '@/utils/failureText'
import { useResourceDetail } from './ResourceDetailContext'

type Place = 'screen' | 'drawer'

const SAID: Record<Place, { key: string; defaultValue: string }> = {
  screen: { key: 'layout.screenFailed', defaultValue: 'This screen stopped on an error and is not shown.' },
  drawer: { key: 'layout.detailsFailed', defaultValue: 'These details stopped on an error and are not shown.' },
}

// What a screen or the detail drawer that threw while drawing shows in its place: a line, the error's message and
// Retry, which draws it again; the drawer's also Close. The header, the sidebar and the screen under a drawer stay.
function Failure({ place, error, onRetry }: { place: Place; error: unknown; onRetry: () => void }) {
  const { t } = useTranslation()
  const { close } = useResourceDetail()
  const said = SAID[place]
  const body = (
    <>
      <p className="text-sm text-ink">{t(said.key, { defaultValue: said.defaultValue })}</p>
      <p className="mt-1 text-sm text-slate-400 break-words" data-testid="screen-boundary-reason">{failureText(error)}</p>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-row" onClick={onRetry}>{t('common.retry', { defaultValue: 'Retry' })}</button>
        {place === 'drawer' && (
          <button type="button" className="btn-row" onClick={close}>{t('common.close', { defaultValue: 'Close' })}</button>
        )}
      </div>
    </>
  )
  if (place === 'drawer') {
    return (
      <div role="alert" data-testid="screen-boundary-drawer" className="fixed inset-y-0 right-0 z-50 w-full max-w-[740px] bg-slate-900 border-l border-hairline p-6 shadow-2xl">
        {body}
      </div>
    )
  }
  return (
    <div role="alert" data-testid="screen-boundary" className="rounded-xl bg-slate-800 border border-hairline p-4">
      {body}
    </div>
  )
}

// Holds an error a screen (Layout's route outlet) or the detail drawer throws while drawing to its own place, where
// React would otherwise take the whole console off the page. `at` is the address: another one draws the children
// again, as Retry does. With no error it draws its children and nothing else.
export default class ScreenBoundary extends Component<{ at: string; place: Place; children: ReactNode }, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false }

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true }
  }

  componentDidUpdate(before: { at: string }) {
    if (this.state.failed && before.at !== this.props.at) this.setState({ error: null, failed: false })
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <Failure place={this.props.place} error={this.state.error} onRetry={() => this.setState({ error: null, failed: false })} />
  }
}
