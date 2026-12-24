import { useEffect } from 'react'
import { useSnackbar } from './snackbarContext'

// Mounted only while there is something to say, so a screen with nothing to say needs no snackbar provider.
export function SnackbarNotice({ message, tone, testId, noticeKey, silent, onShown }: { message: string; tone: 'positive' | 'critical'; testId: string; noticeKey?: string; silent?: boolean; onShown: () => void }) {
  const { show } = useSnackbar()
  useEffect(() => {
    show({ message, tone, testId, key: noticeKey, silent })
    onShown()
  }, [message, tone, testId, noticeKey, silent, show, onShown])
  return null
}
