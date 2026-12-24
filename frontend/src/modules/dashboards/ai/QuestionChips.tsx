import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import type { QuestionScope } from './questionScope'

const ViewExplain = lazy(() => import('./ViewAssist'))

type Asked = QuestionScope & { question: string }

// The questions an author left on a dashboard, a row or a tab. A press asks that one once, as the viewer's own words;
// nothing is asked before. The text is anyone's: it is drawn as text and goes to the model where a person's words go.
export default function QuestionChips({ questions, ask }: { questions: string[] | undefined; ask: (question: string) => QuestionScope }) {
  const { t } = useTranslation()
  const [asked, setAsked] = useState<Asked | null>(null)
  if (!questions?.length) return null
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-fg-neutral-muted" data-testid="author-questions-label">{t('dashboards.ai.authorAsk')}</span>
        <ul className="flex flex-wrap gap-2" aria-label={t('dashboards.ai.authorQuestions')} data-testid="author-questions">
          {questions.map((question, i) => (
            <li key={`${i}:${question}`} className="max-w-full">
              <ActionButton size="xsmall" className="h-auto min-h-8 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]" onClick={() => setAsked({ ...ask(question), question })} data-testid="author-question">{question}</ActionButton>
            </li>
          ))}
        </ul>
      </div>
      {asked && asked.sent === 0 && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="author-nothing">{t(asked.total > 0 ? 'dashboards.ai.authorUnfilled' : asked.ownTime > 0 ? 'dashboards.ai.authorOnlyOwnTime' : 'dashboards.ai.authorNothing')}</p>}
      {asked && asked.sent > 0 && (
        <Suspense fallback={null}>
          <ViewExplain
            key={asked.question}
            input={asked.input}
            heading={asked.question}
            note={`${t('dashboards.ai.authorReads', { sent: asked.sent, total: asked.total })}${asked.ownTime > 0 ? ` ${t('dashboards.ai.authorOwnTime', { count: asked.ownTime })}` : ''}`}
            onClose={() => setAsked(null)}
          />
        </Suspense>
      )}
    </>
  )
}
