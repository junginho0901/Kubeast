import { useId } from 'react'
// What the server held back, kept or points to: a query whose namespace the person cannot see (not put in), one put in
// with a name kept from the query in the box, and what is in another store. The person chooses; nothing is asked or
// changed until they press.
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import type { ElsewhereQuery, HeldQuery, KeptQuery, ScreenAction } from './assist'
import type { StoreSignal } from './queryScope'
import type { ValueOffer } from './valueOffer'

export interface Held {
  namespaces?: HeldQuery[]
  // held for a name in angle brackets that may be a real value
  fill?: { ref_id: string; names: string[]; expr: string; with?: ScreenAction[] }[]
  kept?: KeptQuery[]
  // shown by the screen only while the query returned nothing
  elsewhere?: ElsewhereQuery[]
  values?: ValueOffer[]
  // the panel has more than one query: each line says which it is of
  labelled?: boolean
  store?: StoreSignal
  // the answer gave a query for this store all the same, and it is in the box
  put?: boolean
  // the metrics store holds other clusters' series too
  shared?: boolean
}

export function NotPut({ held, disabled, onQuery, onStore }: {
  held: Held
  disabled?: boolean
  // puts this query where the answer's would have gone
  onQuery: (ref: string, expr: string) => void
  // asks the same words again in the other store; none where the store cannot be changed
  onStore?: (signal: StoreSignal) => void
}) {
  const id = useId()
  const { t } = useTranslation()
  const { namespaces = [], fill = [], kept = [], elsewhere = [], values = [], store, put, labelled, shared } = held
  const of = (ref: string) => (labelled ? `${t('dashboards.ai.ofQuery', { ref })} ` : '')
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
              {of(q.ref_id)}
              {t('dashboards.ai.namespaceMissing', { name })}
              {shared && ` ${t('dashboards.ai.namespaceShared')}`}
              {q.choices.length > 0 && ` ${t('dashboards.ai.namespacePick')}`}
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
      {fill.map((q) => (
        <div key={q.ref_id} className="flex flex-col items-start gap-2" data-testid="ai-fill-in">
          <p id={`${id}-${q.ref_id}`} role="status" className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
            {of(q.ref_id)}
            {t('dashboards.ai.fillIn', { names: q.names.join(', '), interpolation: { escapeValue: false } })}
          </p>
          <code className="text-xs text-fg-neutral [overflow-wrap:anywhere]">{q.expr}</code>
          <ActionButton size="xsmall" disabled={disabled} aria-describedby={`${id}-${q.ref_id}`} onClick={() => onQuery(q.ref_id, q.expr)} data-testid="ai-fill-in-put">{t('dashboards.ai.putAsIs')}</ActionButton>
        </div>
      ))}
      {elsewhere.map((q) => (
        <div key={q.ref_id} className="flex flex-col items-start gap-2" data-testid="ai-namespace-elsewhere">
          <p role="status" className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
            {of(q.ref_id)}
            {t('dashboards.ai.namespaceElsewhere', { name: q.name, label: q.label, interpolation: { escapeValue: false } })}
          </p>
          <ActionButton size="xsmall" disabled={disabled} onClick={() => onQuery(q.ref_id, q.expr)} data-testid="ai-namespace-elsewhere-go">{t('dashboards.ai.namespaceElsewhereGo')}</ActionButton>
        </div>
      ))}
      {values.map((q) => (
        <div key={q.ref_id} className="flex flex-col items-start gap-2" data-testid="ai-value-missing">
          <p role="status" className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
            {of(q.ref_id)}
            {t('dashboards.ai.valueMissing', { label: q.label, value: q.value, interpolation: { escapeValue: false } })}
          </p>
          <div className="flex flex-wrap gap-2">
            {q.choices.map((c) => (
              <ActionButton key={c.name} size="xsmall" disabled={disabled} onClick={() => onQuery(q.ref_id, c.expr)} data-testid="ai-value-choice">{c.name}</ActionButton>
            ))}
          </div>
        </div>
      ))}
      {kept.map((q) => (
        <div key={q.ref_id} className="flex flex-col items-start gap-2" data-testid="ai-namespace-kept">
          <p role="status" className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
            {of(q.ref_id)}
            {t('dashboards.ai.namespaceKept', { name: q.names.join(', ') })}
            {q.unseen && ` ${t('dashboards.ai.namespaceKeptUnseen')}`}
            {q.named.length > 0 && ` ${t('dashboards.ai.namespaceKeptNamed', { named: q.named.join(', ') })}`}
          </p>
          {q.choices.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {q.choices.map((c) => (
                <ActionButton key={c.name} size="xsmall" disabled={disabled} onClick={() => onQuery(q.ref_id, c.expr)} data-testid="ai-namespace-swap">{t('dashboards.ai.namespaceSwap', { name: c.name })}</ActionButton>
              ))}
            </div>
          )}
        </div>
      ))}
    </>
  )
}
