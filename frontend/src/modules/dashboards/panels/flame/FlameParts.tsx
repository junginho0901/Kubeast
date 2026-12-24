import { Box } from '@/components/ui/Box'
import { ActionButton } from '@/components/ui/ActionButton'
import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import '../../strings'
import { tokenColor } from '../../format'
import { FLAME_MINIMAP_WIDTH, minimapOf, nameToken, stackText, type FlameBasis, type FlameNode } from './model'

const ROW = 4

// The whole tree small, with the shown frame marked; a click on it shows the frame under the click. It is drawn from the
// tree the view already holds, once a tree or a focus changes, and reads nothing.
export function FlameMinimap({ tree, focus, onFocus, testId = 'flame-minimap' }: { tree: FlameNode; focus: readonly string[]; onFocus: (path: string[]) => void; testId?: string }) {
  const { t } = useTranslation()
  const map = useMemo(() => minimapOf(tree, focus), [tree, focus])
  if (map.rects.length === 0) return null
  const W = FLAME_MINIMAP_WIDTH
  const h = map.rows * ROW
  return (
    <Box padding="none" className="flex w-fit shrink-0">
    <svg role="group" aria-label={t('dashboards.flame.minimap')} viewBox={`0 0 ${W} ${h}`} width={W} height={h} data-testid={testId}>
      {map.rects.map((r) => (
        <rect
          key={r.path.join('\u0000')}
          x={r.x}
          y={r.depth * ROW}
          width={Math.max(0.5, r.w - 0.3)}
          height={ROW - 0.5}
          fill={tokenColor(nameToken(r.node.name))}
          fillOpacity={0.7}
          className="cursor-pointer"
          onClick={() => onFocus(r.path)}
          data-testid={`${testId}-rect`}
        >
          <title>{r.node.name}</title>
        </rect>
      ))}
      <rect x={map.window.x * W} y={0} width={map.window.w * W} height={h} fill="none" stroke="currentColor" strokeWidth={1.5} pointerEvents="none" data-testid={`${testId}-window`} data-x={map.window.x.toFixed(4)} data-w={map.window.w.toFixed(4)} />
    </svg>
    </Box>
  )
}

// One button that turns the share's basis between the whole graph and the frame being shown (pressed = the shown frame).
export function FlameBasisButton({ basis, onChange, testId = 'flame-basis' }: { basis: FlameBasis; onChange: (b: FlameBasis) => void; testId?: string }) {
  const { t } = useTranslation()
  return (
    <ActionButton size="xsmall" aria-pressed={basis === 'view'} onClick={() => onChange(basis === 'root' ? 'view' : 'root')} data-testid={testId} data-basis={basis}>
      {t('dashboards.flame.basis')}
    </ActionButton>
  )
}

// The menu of a frame, opened by a click or Enter on it (Shift+click or Shift+Enter shows the frame alone instead): copy its name,
// copy its stack and, where the screen gives them, show it alone, its sandwich and the fold of its package. It reads nothing; a copy is the browser's own clipboard, written when asked.
export function FlameMenu({ name, path, onClose, onSandwich, onFocus, group, testId = 'flame-menu' }: { name: string; path: readonly string[]; onClose: () => void; onSandwich?: (name: string) => void; onFocus?: (path: string[]) => void; group?: { label: string; run: () => void }; testId?: string }) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const items = () => Array.from(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
  // on open the first item takes the focus; on close the focus goes back to where it was
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const from = document.activeElement as HTMLElement | null
    items()[0]?.focus()
    return () => from?.focus?.()
  }, [])
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => undefined, () => undefined)
    onClose()
  }
  const onKeyDown = (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const list = items()
    if (list.length === 0) return
    const at = list.findIndex((b) => b === document.activeElement)
    list[(at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length].focus()
  }
  return (
    <div ref={box} role="menu" aria-label={t('dashboards.flame.menu', { name })} onKeyDown={onKeyDown} className="flex flex-wrap items-center gap-2 text-xs" data-testid={testId}>
      <span className="truncate text-fg-neutral-muted">{name}</span>
      {onFocus && <ActionButton size="xsmall" role="menuitem"  onClick={() => { onFocus([...path]); onClose() }} data-testid={`${testId}-focus`}>{t('dashboards.flame.focusBlock')}</ActionButton>}
      <ActionButton size="xsmall" role="menuitem"  onClick={() => copy(name)} data-testid={`${testId}-copy-name`}>{t('dashboards.flame.copyName')}</ActionButton>
      {path.length > 0 && <ActionButton size="xsmall" role="menuitem"  onClick={() => copy(stackText(path))} data-testid={`${testId}-copy-stack`}>{t('dashboards.flame.copyStack')}</ActionButton>}
      {onSandwich && <ActionButton size="xsmall" role="menuitem"  onClick={() => { onSandwich(name); onClose() }} data-testid={`${testId}-sandwich`}>{t('dashboards.profiles.sandwichOf', { name })}</ActionButton>}
      {group && <ActionButton size="xsmall" role="menuitem"  onClick={() => { group.run(); onClose() }} data-testid={`${testId}-group`}>{group.label}</ActionButton>}
      <ActionButton size="xsmall" role="menuitem"  onClick={onClose} data-testid={`${testId}-close`}>{t('dashboards.flame.menuClose')}</ActionButton>
    </div>
  )
}
