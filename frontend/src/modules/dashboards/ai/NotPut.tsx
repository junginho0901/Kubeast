// Why a query the AI wrote is not in the box: a namespace the person named is not among those they can see, or what they
// look for is in another store. The person chooses; nothing is asked or changed until they press.
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import type { AssistAnswer } from './assist'
import type { StoreSignal } from './queryScope'

export interface Held {
  namespace?: AssistAnswer['namespace']
  store?: StoreSignal
}

export function NotPut({ held, disabled, onQuery, onStore }: {
  held: Held
  disabled?: boolean
  // puts this query where the answer's would have gone
  onQuery: (expr: string) => void
  // asks the same words again in the other store; none where the store cannot be changed
  onStore?: (signal: StoreSignal) => void
}) {
  const { t } = useTranslation()
  const { namespace, store } = held
  if (store) {
    return (
      <div className="flex flex-col items-start gap-2" data-testid="ai-other-store">
        <p role="status" className="text-sm text-fg-neutral">{t(`dashboards.ai.otherStore.${store}`)}</p>
        {onStore && <ActionButton size="xsmall" disabled={disabled} onClick={() => onStore(store)} data-testid="ai-other-store-go">{t(`dashboards.ai.searchIn.${store}`)}</ActionButton>}
      </div>
    )
  }
  if (!namespace) return null
  const names = namespace.names.join(', ')
  return (
    <div className="flex flex-col items-start gap-2" data-testid="ai-namespace-missing">
      <p role="status" className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
        {t('dashboards.ai.namespaceMissing', { name: names })}
        {namespace.choices.length > 0 && ` ${t('dashboards.ai.namespacePick')}`}
      </p>
      <div className="flex flex-wrap gap-2">
        {namespace.choices.map((c) => (
          <ActionButton key={c.name} size="xsmall" disabled={disabled} onClick={() => onQuery(c.expr)} data-testid="ai-namespace-choice">{c.name}</ActionButton>
        ))}
        <ActionButton size="xsmall" variant="ghost" disabled={disabled} onClick={() => onQuery(namespace.expr)} data-testid="ai-namespace-keep">{t('dashboards.ai.namespaceKeep', { name: names })}</ActionButton>
      </div>
    </div>
  )
}
