import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from '@/components/ui/icons'
import { LinkButton } from '@/components/ui/LinkButton'
import type { GraphPath as Path, PathStep } from './graphPath'

const MAX_SHOWN = 4

// The path of the object the drawer shows, one line above the graph: its group, then its owners down to it. A step
// opens that object's drawer; a path of more than MAX_SHOWN steps folds its middle into one button.
export function PathBar({ path, onOpen }: { path: Path; onOpen: (step: PathStep) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const { steps } = path
  const fold = !open && steps.length > MAX_SHOWN
  const shown: (PathStep | null)[] = fold ? [steps[0], null, ...steps.slice(-2)] : steps
  const sep = <ChevronRight className="h-3 w-3 shrink-0 text-fg-neutral-subtle" aria-hidden="true" />
  return (
    <nav aria-label={t('resourceGraph.path', 'Path')} className="shrink-0 flex flex-wrap items-center gap-1 border-b border-stroke-neutral-muted bg-bg-layer-default px-5 py-1.5 text-xs text-fg-neutral-muted" data-testid="graph-path">
      {path.group && (
        <>
          <span className="text-fg-neutral-muted" data-testid="graph-path-group">{t(`resourceGraph.groupBy.${path.group.by}`, path.group.by)}: <span className="text-fg-neutral">{path.group.value}</span></span>
          {sep}
        </>
      )}
      {shown.map((s, i) => (
        <span key={s ? `${s.kind}/${s.name}` : 'fold'} className="flex items-center gap-1 min-w-0">
          {i > 0 && sep}
          {s ? (
            <LinkButton tone="neutral" onClick={() => onOpen(s)} aria-current={i === shown.length - 1 ? 'location' : undefined} className="max-w-[16rem] truncate aria-[current]:font-medium" title={`${s.kind} ${s.name}`}>
              <span className="text-fg-neutral-muted">{s.kind}</span> <span className="text-fg-neutral">{s.name}</span>
            </LinkButton>
          ) : (
            <LinkButton tone="neutral" onClick={() => setOpen(true)} aria-label={t('resourceGraph.pathMore', { defaultValue: '{{n}} more', n: steps.length - 3 })} data-testid="graph-path-fold">…</LinkButton>
          )}
        </span>
      ))}
    </nav>
  )
}
