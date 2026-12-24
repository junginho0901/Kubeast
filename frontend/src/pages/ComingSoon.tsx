import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { Card } from '@/components/ui/Card'

type ComingSoonProps = {
  title: string
  description?: string
}

export default function ComingSoon({ title, description }: ComingSoonProps) {
  const location = useLocation()
  const { t } = useTranslation()

  return (
    <div className="min-h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <Card className="mx-auto max-w-3xl">
        <div className="text-xs text-fg-neutral-muted">{t('comingSoon.badge', 'Coming soon')}</div>
        <h1 className="mt-3 text-screen-title text-fg-neutral [overflow-wrap:anywhere]">{title}</h1>
        <p className="mt-4 text-fg-neutral-muted">
          {description || t('comingSoon.description', 'This section is being prepared. The sidebar structure is ready and features will be filled in next.')}
        </p>
        <div className="mt-6 text-sm text-fg-neutral-muted [overflow-wrap:anywhere]">
          {t('comingSoon.route', 'Route:')} <span className="font-mono text-fg-neutral">{location.pathname}</span>
        </div>
      </Card>
    </div>
  )
}
