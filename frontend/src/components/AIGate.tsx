import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot } from '@/components/ui/icons'
import { useAIState } from '@/hooks/usePrometheusQuery'
import { Card } from '@/components/ui/Card'
import RouteFallback from './RouteFallback'

// Wraps the AI pages (chat, AI models, AI usage): with chart ai.enabled off the
// route stays reachable by URL but shows this notice instead of a page whose
// every call would end in the gateway's 503. Until the features answer it shows the loading page, so nothing asks first.
export default function AIGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const ai = useAIState()
  if (ai === 'wait') return <RouteFallback />
  if (ai === 'on') return <>{children}</>
  return (
    <Card className="m-6 flex items-start gap-3" data-testid="ai-disabled-notice">
      <Bot className="w-5 h-5 mt-0.5 text-fg-neutral-muted shrink-0" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <div className="font-semibold text-fg-neutral">{t('ai.disabled.title', { defaultValue: 'AI is off in this installation' })}</div>
        <p className="mt-1 text-sm text-fg-neutral-muted">{t('ai.disabled.body', { defaultValue: 'The chart was installed with ai.enabled: false, so there is no AI service, no AI tools and no MCP server here.' })}</p>
      </div>
    </Card>
  )
}
