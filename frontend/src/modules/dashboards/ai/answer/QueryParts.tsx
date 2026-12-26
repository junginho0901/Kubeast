import { useTranslation } from 'react-i18next'

import type { Calc, QueryParts as Parts } from './parts'

// the functions said in words beside their name; any other keeps its name alone
const WORDS = new Set(['sum', 'avg', 'min', 'max', 'count', 'rate', 'increase', 'topk', 'bottomk', 'histogram_quantile', 'count_over_time', 'quantile_over_time'])
const BOXES = ['what', 'conditions', 'grouping', 'calc', 'window', 'other'] as const

/** What a query counts, one row a box; an empty box is left out. `parts` null says the query was not read. */
export function QueryParts({ parts }: { parts: Parts | null }) {
  const { t } = useTranslation()
  if (!parts) return <p className="text-sm text-fg-neutral-muted" data-testid="ai-query-parts-unread">{t('dashboards.aiParts.unread')}</p>
  const calc = (c: Calc) => {
    const written = [c.name, ...c.args].join(' ')
    return WORDS.has(c.name) ? `${t(`dashboards.aiParts.fn.${c.name}`)} (${written})` : written
  }
  return (
    // the label takes its own width and the value the rest, broken anywhere: nothing runs off a narrow screen
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm" data-testid="ai-query-parts">
      {BOXES.map((box) => {
        const values = box === 'calc' ? parts.calc.map(calc) : parts[box]
        if (values.length === 0) return null
        return (
          <div key={box} className="contents" data-testid={`ai-query-parts-${box}`}>
            <dt className="text-fg-neutral-muted">{t(`dashboards.aiParts.${box}`)}</dt>
            <dd className="min-w-0 break-all">
              {values.map((v, i) => (
                <span key={i}>
                  {i > 0 ? ', ' : ''}
                  {box === 'calc' ? v : <code>{v}</code>}
                </span>
              ))}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
