import { Children, isValidElement, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ToggleButton } from '@/components/ui/ToggleButton'

// <details>/<summary> in chat markdown (tool calls with their arguments and results) as a disclosure button and
// region that opens with the sidebar groups' height transition. The closed region is inert, so what is inside is
// out of the tab order. Pass both to ReactMarkdown: components={{ details: MarkdownDetails, summary: MarkdownSummary }}.
// ] and [ move between the buttons of one answer (ChatAnswerMarkdown, utils/toolBlockKeys); a block that holds a long
// result offers a button that wraps its lines instead of scrolling them sideways.

export function MarkdownSummary({ children }: { children?: ReactNode }) {
  return <>{children}</>
}

export function MarkdownDetails({ children, open }: { children?: ReactNode; open?: boolean }) {
  const { t } = useTranslation()
  const [isOpen, setOpen] = useState(Boolean(open))
  const [wrapped, setWrapped] = useState(false)
  const parts = Children.toArray(children)
  const summary = parts.find((c) => isValidElement(c) && c.type === MarkdownSummary)
  // the block that holds the result text itself (a code block), not the one that holds other blocks
  const holdsResult = parts.some((c) => isValidElement(c) && c.type === 'pre')
  return (
    <div className="md-details" data-open={isOpen || undefined} data-wrap={wrapped || undefined}>
      <button
        type="button"
        className="md-summary"
        aria-expanded={isOpen}
        aria-keyshortcuts="[ ]"
        title={t('aiChat.toolResults.keyHint')}
        onClick={() => setOpen((o) => !o)}
      >
        {summary}
      </button>
      <div
        className={`grid transition-[grid-template-rows,opacity] motion-reduce:transition-none duration-200 ease-out ${
          isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
        inert={!isOpen}
        data-testid="md-details-body"
      >
        <div className="min-h-0 overflow-hidden">
          {holdsResult && (
            <div className="mx-4 mt-2 flex justify-end">
              <ToggleButton size="tiny" className="min-h-[24px] text-t1" pressed={wrapped} onPressedChange={setWrapped} data-testid="md-wrap-toggle">
                {wrapped ? t('aiChat.toolResults.noWrap') : t('aiChat.toolResults.wrap')}
              </ToggleButton>
            </div>
          )}
          {parts.filter((c) => c !== summary)}
        </div>
      </div>
    </div>
  )
}
