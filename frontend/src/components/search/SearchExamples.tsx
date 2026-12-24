import { useTranslation } from 'react-i18next'
import { Lightbulb } from '@/components/ui/icons'
import { ActionCard } from '@/components/ui/ActionCard'
import { Badge } from '@/components/ui/Badge'
import { EXAMPLE_QUERIES } from './exampleQueries'

interface Props {
  onSelect: (types: string[], query: string) => void
}

export default function SearchExamples({ onSelect }: Props) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col items-center gap-4 py-8">
      <div className="flex items-center gap-2 text-fg-neutral-muted">
        <Lightbulb className="w-5 h-5" />
        <span className="text-sm font-medium">
          {t('advancedSearch.examplesTitle', 'Example queries')}
        </span>
      </div>
      <div className="flex flex-wrap gap-2 justify-center max-w-2xl">
        {EXAMPLE_QUERIES.map((ex, i) => (
          <ActionCard
            key={i}
            onClick={() => onSelect(ex.types, ex.query)}
            className="group flex max-w-full flex-col items-start gap-1"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{ex.types.length === 0 ? t('advancedSearch.examplesAll', 'All') : ex.label}</Badge>
              <span className="text-xs text-fg-neutral-subtle">{t(`advancedSearch.examples.${ex.key}`, ex.description)}</span>
            </div>
            <code className="text-xs text-fg-neutral font-mono [overflow-wrap:anywhere] group-hover:text-fg-neutral transition-colors">
              {ex.query}
            </code>
          </ActionCard>
        ))}
      </div>
    </div>
  )
}
