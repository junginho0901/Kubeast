import type { ReactNode } from 'react'

export interface StatCardDef {
  /** the state the card keeps in the list (`?state=`); null is Total, which clears it */
  state: string | null
  label: string
  value: ReactNode
  /** the label's colour class; the card keeps the page's own box classes in `boxClass` */
  labelClass: string
  boxClass?: string
}

interface Props {
  cards: readonly StatCardDef[]
  /** the state the list is cut to now, or null */
  active: string | null
  onPick: (state: string | null) => void
  /** the grid the cards sit in, as the page had it */
  className: string
  testId?: string
}

/**
 * The summary cards of a list as buttons: pressing one keeps the rows of that state, pressing it again or Total shows all.
 * The numbers on the cards are the counts before the state is applied, as they were, so a pressed card still says how many
 * rows it holds.
 */
export function StatCards({ cards, active, onPick, className, testId }: Props) {
  return (
    <div className={`seed-stats ${className}`} data-testid={testId} role="group">
      {cards.map((card) => {
        const pressed = card.state !== null && card.state === active
        return (
          <button
            key={card.state ?? 'total'}
            type="button"
            aria-pressed={card.state === null ? active === null : pressed}
            onClick={() => onPick(card.state === null || pressed ? null : card.state)}
            data-testid={`stat-card-${card.state ?? 'total'}`}
            className={`text-left px-4 py-2.5 transition-colors hover:bg-slate-700/50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-400 aria-pressed:bg-slate-700/70 ${card.boxClass ?? ''}`}
          >
            <span className={`block text-xs leading-4 whitespace-nowrap ${card.labelClass}`}>{card.label}</span>
            <span className="mt-1 block text-lg font-medium tabular-nums text-ink">{card.value}</span>
          </button>
        )
      })}
    </div>
  )
}
