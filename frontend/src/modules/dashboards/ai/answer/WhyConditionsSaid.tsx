// The sentence "Why is it empty?" says about the query's own conditions.

import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'

import { errorText } from '../../variableState'

import type { ConditionState } from './useConditionWhy'

export function ConditionSaid({ state, onQuery, limited = false }: { state: ConditionState; onQuery?: (query: string) => void; limited?: boolean }) {
  const { t } = useTranslation()
  if (state.error) return <p data-testid="why-condition-failed">{t('dashboards.aiWhy.failed', { reason: errorText(state.error) })}</p>
  if (state.reading) return <p data-testid="why-condition-reading">{t('dashboards.aiWhy.reading')}</p>
  const why = state.why
  if (!why) return null
  const params: Record<string, string> = {
    ...('condition' in why ? { condition: why.condition } : {}),
    ...('label' in why ? { label: why.label } : {}),
    ...('selector' in why ? { selector: why.selector } : {}),
    ...('step' in why ? { step: why.step } : {}),
    ...('filters' in why ? { filters: why.filters.join(' ') } : {}),
  }
  return (
    <div className="flex flex-col items-center gap-1 [overflow-wrap:anywhere]" data-testid="why-condition" data-kind={why.kind}>
      <p>
        {state.of ? `${t('dashboards.aiWhy.query', { refId: state.of })} ` : ''}
        {why.offset ? `${why.offset.startsWith('-') ? t('dashboards.aiWhy.offsetLater', { offset: why.offset, by: why.offset.slice(1) }) : t('dashboards.aiWhy.offsetEarlier', { offset: why.offset, by: why.offset })} ` : ''}
        {t(`dashboards.aiWhy.${why.kind}`, params)}
      </p>
      {limited && why.kind !== 'unknown' && why.kind !== 'limit' && <p data-testid="why-condition-limited">{t('dashboards.aiWhy.limited')}</p>}
      {why.kind === 'noValue' && (
        <p className="flex flex-wrap items-center justify-center gap-1">
          <span>{t('dashboards.aiWhy.values', { label: why.label })}</span>
          {onQuery && why.fixes.length > 0
            ? why.fixes.map((f) => <ActionButton key={f.value} size="xsmall" onClick={() => onQuery(f.query)} aria-label={t('dashboards.aiWhy.use', { value: f.value })}>{f.value}</ActionButton>)
            : <span className="font-mono">{why.values.join(', ')}</span>}
        </p>
      )}
    </div>
  )
}
