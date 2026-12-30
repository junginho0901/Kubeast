import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { LinkActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { reauthReturn } from '@/services/identityConfirm'
import { SSO_ERROR_KEYS } from '@/utils/ssoErrors'

// Where the identity provider sends a person asked again who they are: on to the page they left, or why it did not
// work. Their session is as it was after a failure.
export default function Reauth() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback }) as string
  const [params] = useSearchParams()
  const error = params.get('error')
  const back = reauthReturn()

  useEffect(() => {
    // a full load: the page reads the session and its cookie anew
    if (!error) window.location.replace(back)
  }, [error, back])

  if (!error) return null
  const words = Object.hasOwn(SSO_ERROR_KEYS, error) ? SSO_ERROR_KEYS[error] : null
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--ui-page)] px-4 py-8">
      <Card className="w-full max-w-lg space-y-4">
        <h1 className="text-lg font-semibold text-fg-neutral">{tr('identityConfirm.reauthTitle', 'Not confirmed')}</h1>
        <Callout tone="critical" role="alert" data-testid="reauth-error">
          {words ? tr(words[0], words[1]) : tr('login.errors.ssoFailed', 'Single sign-on failed. Try again.')}
        </Callout>
        <div className="flex justify-end">
          <LinkActionButton variant="brandSolid" href={back}>{tr('identityConfirm.back', 'Go back')}</LinkActionButton>
        </div>
      </Card>
    </div>
  )
}
