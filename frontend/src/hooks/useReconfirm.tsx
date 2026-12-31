import { useState } from 'react'

import { IdentityConfirm } from '@/components/IdentityConfirm'
import { afterRefusal, keepReauthReturn, type RecentSignInRefusal } from '@/services/identityConfirm'

// An action of a page the server may refuse until the person says again who they are (403
// recent_sign_in_required): the window it opens, and the request sent again once.

interface Asking {
  refusal: RecentSignInRefusal
  retry: () => void
  keep?: () => void
  cancel?: () => void
}

export function useReconfirm() {
  const [asking, setAsking] = useState<Asking | null>(null)

  /** True when the failure asks who the person is: the window opens, and the page says nothing of its own. */
  const ask = (error: unknown, sentAgain: boolean | undefined, retry: () => void, keep?: () => void, cancel?: () => void): boolean => {
    const refusal = afterRefusal(error, !!sentAgain)
    if (!refusal) return false
    setAsking({ refusal, retry, keep, cancel })
    return true
  }

  const dialog = asking ? (
    <IdentityConfirm
      refusal={asking.refusal}
      again={!asking.keep}
      onClose={() => {
        setAsking(null)
        asking.cancel?.()
      }}
      onConfirmed={() => {
        setAsking(null)
        asking.retry()
      }}
      onLeave={() => {
        asking.keep?.()
        keepReauthReturn(window.location.pathname + window.location.search)
      }}
    />
  ) : null

  return { ask, dialog, asking: asking !== null }
}
