import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Compass } from '@/components/ui/icons'
import { LinkActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'

// Any address no route matches, inside the signed-in layout (the sidebar stays,
// so there is a way back). Without it the page was blank.
export default function NotFound() {
  const { t } = useTranslation()
  const location = useLocation()
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center text-center px-6" data-testid="not-found">
      <Card className="mb-4">
        <Compass className="w-8 h-8 text-fg-neutral-subtle" />
      </Card>
      <h1 className="text-screen-title tracking-[-0.02em] text-fg-neutral">{t('notFound.title', { defaultValue: 'Page not found' })}</h1>
      <p className="mt-2 max-w-md text-sm text-fg-neutral-muted [overflow-wrap:anywhere]">
        {t('notFound.body', { path: location.pathname, defaultValue: 'There is no screen at {{path}}.' })}
      </p>
      <LinkActionButton to="/" variant="brandSolid" className="mt-4" data-testid="not-found-home">
        {t('notFound.home', { defaultValue: 'Go to Overview' })}
      </LinkActionButton>
    </div>
  )
}
