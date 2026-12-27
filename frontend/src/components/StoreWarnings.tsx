import { useTranslation } from 'react-i18next'
import { storeWarningText } from '@/utils/storeWarningText'

// What the metrics store's registration leaves out of numbers the server or a range read gave.
export function StoreWarnings({ warnings }: { warnings?: string[] }) {
  const { t } = useTranslation()
  return <>{(warnings ?? []).slice(0, 2).map((w) => <p key={w} className="text-xs text-fg-neutral-muted" data-testid="store-warnings">{storeWarningText(t, w)}</p>)}</>
}
