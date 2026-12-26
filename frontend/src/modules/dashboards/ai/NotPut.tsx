// What the server held back or points to: a query whose namespace the person cannot see, or that keeps a name their words
// replace, and what is in another store. The person chooses; nothing is asked or changed until they press.
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import type { HeldQuery } from './assist'
import type { StoreSignal } from './queryScope'

export interface Held {
  namespaces?: HeldQuery[]
  store?: StoreSignal
  // the answer gave a query for this store all the same, and it is in the box
  put?: boolean
}

export function NotPut({ held, disabled, onQuery, onStore }: {
  held: Held
  disabled?: boolean
  // puts this query where the answer's would have gone
  onQuery: (ref: string, expr: string) => void
  // asks the same words again in the other store; none where the store cannot be changed
  onStore?: (signal: StoreSignal) => void
}) {
  const { t } = useTranslation()
  const { namespaces = [], store, put } = held
  return (
    <>
      {store && (
        <div className="flex flex-col items-start gap-2" data-testid="ai-other-store">
          <p role="status" className="text-sm text-fg-neutral">{t(put ? `dashboards.ai.otherStoreAlso.${store}` : `dashboards.ai.otherStore.${store}`)}</p>
          {onStore && <ActionButton size="xsmall" disabled={disabled} onClick={() => onStore(store)} data-testid="ai-other-store-go">{t(`dashboards.ai.searchIn.${store}`)}</ActionButton>}
        </div>
      )}
      {namespaces.map((q) => {
        const name = q.names.join(', ')
        return (
          <div key={q.ref_id} className="flex flex-col items-start gap-2" data-testid="ai-namespace-missing">
            <p role="status" className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
              {q.why === 'not_named'
                ? t('dashboards.ai.namespaceNotNamed', { name, named: q.choices.map((c) => c.name).join(', ') })
                : t('dashboards.ai.namespaceMissing', { name })}
              {q.why !== 'not_named' && q.choices.length > 0 && ` ${t('dashboards.ai.namespacePick')}`}
            </p>
            <div className="flex flex-wrap gap-2">
              {q.choices.map((c) => (
                <ActionButton key={c.name} size="xsmall" disabled={disabled} onClick={() => onQuery(q.ref_id, c.expr)} data-testid="ai-namespace-choice">{c.name}</ActionButton>
              ))}
              <ActionButton size="xsmall" variant="ghost" disabled={disabled} onClick={() => onQuery(q.ref_id, q.expr)} data-testid="ai-namespace-keep">{t('dashboards.ai.namespaceKeep', { name })}</ActionButton>
            </div>
          </div>
        )
      })}
    </>
  )
}
