import { useTranslation } from 'react-i18next'

import { diffQuery } from './diff'

/** What the new query adds to the old one and takes from it: underlined and struck through, and said to a screen reader. */
export function QueryDiff({ before, after }: { before: string; after: string }) {
  const { t } = useTranslation()
  const diff = diffQuery(before, after)
  if (diff.kind !== 'changed') {
    return <p className="text-sm text-fg-neutral-muted" data-testid={`ai-query-diff-${diff.kind}`}>{t(`dashboards.aiParts.diff.${diff.kind}`)}</p>
  }
  return (
    <div className="text-sm" data-testid="ai-query-diff">
      <p className="text-fg-neutral-muted">{t('dashboards.aiParts.diff.title')}</p>
      <code className="block whitespace-pre-wrap break-all">
        {diff.pieces.map((p, i) => {
          if (p.op === 'same') return <span key={i}>{p.text}</span>
          const Tag = p.op === 'add' ? 'ins' : 'del'
          return (
            <Tag key={i} className={p.op === 'add' ? 'font-semibold underline' : 'text-fg-neutral-muted line-through'}>
              <span className="sr-only">{t(`dashboards.aiParts.diff.${p.op}Start`)}</span>
              {p.text}
              <span className="sr-only">{t(`dashboards.aiParts.diff.${p.op}End`)}</span>
            </Tag>
          )
        })}
      </code>
    </div>
  )
}
