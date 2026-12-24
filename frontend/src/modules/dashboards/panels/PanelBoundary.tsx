import { ActionButton } from '@/components/ui/ActionButton'
import { Component, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  children: ReactNode
  resetKey: unknown
  failed: string
  retry: string
}

// Holds one panel's drawing: an error thrown while a body draws leaves a line and a button to draw it again in that
// panel's place, not the whole screen stopped. It draws again by itself when the panel's answer or range changes.
class Boundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false })
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral-muted" data-testid="panel-draw-failed">
        <span>{this.props.failed}</span>
        <ActionButton size="xsmall" onClick={() => this.setState({ failed: false })}>{this.props.retry}</ActionButton>
      </div>
    )
  }
}

export default function PanelBoundary({ children, resetKey }: { children: ReactNode; resetKey: unknown }) {
  const { t } = useTranslation()
  return <Boundary resetKey={resetKey} failed={t('dashboards.chart.drawFailed')} retry={t('dashboards.chart.drawRetry')}>{children}</Boundary>
}
