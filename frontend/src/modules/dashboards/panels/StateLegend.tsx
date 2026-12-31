import { tokenColor } from '../format'
import type { StateLook } from './states'

// The legend of a state timeline and a status history: each state's colour and words, along the bottom or down the right.
export default function StateLegend({ entries, look, testId }: { entries: readonly { text: string; token?: string }[]; look: StateLook; testId: string }) {
  if (!look.legend || entries.length === 0) return null
  const column = look.legendTable || look.legendRight
  return (
    <ul
      className={`flex gap-x-3 gap-y-0.5 text-xs text-fg-neutral-muted ${column ? 'min-h-0 flex-col overflow-auto' : 'flex-wrap'} ${look.legendRight ? 'max-w-[40%] shrink-0' : column ? 'max-h-[30%]' : ''}`}
      style={look.legendRight && look.legendWidth ? { width: look.legendWidth } : undefined}
      data-testid={testId}
    >
      {entries.map((l) => (
        <li key={`${l.text}|${l.token}`} className={`flex items-center gap-1 ${look.legendTable ? 'border-b border-stroke-neutral-muted' : ''}`}>
          <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full forced-color-adjust-none" style={{ background: tokenColor(l.token) }} />
          <span className="truncate">{l.text}</span>
        </li>
      ))}
    </ul>
  )
}
