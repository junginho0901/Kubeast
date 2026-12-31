import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import type { Variable } from '../model'
import { unlinkedVariable } from '../libraryVariables'
import LibraryVariablePicker from './LibraryVariablePicker'
import { moveVariable } from './draft'
import VariableEditor from './VariableEditor'
import LinkedVariableEditor from './LinkedVariableEditor'
import VariableImpactDialog from './VariableImpactDialog'
import VariableDeps from './VariableDeps'
import { renameUses, variableUses, withRowVariables, type DocParts, type Use } from './variableImpact'

// the parts of the dashboard a rename may rewrite
// (the dashboard's own variables too, which a row's rename reports back since this editor holds the row's list)
export type VariableDoc = Pick<DocParts, 'panels' | 'layout' | 'links' | 'annotations'> & { variables?: Variable[] }
// what a rename hands back: the annotations are always named (undefined where there are none), so none is left behind
export type RenamedParts = Pick<DocParts, 'panels' | 'layout' | 'links'> & { variables?: Variable[]; annotations: DocParts['annotations'] }

// The variables tab: the dashboard's variables in the order they are worked out (each may name the ones before it),
// moved up and down with buttons, added, edited and removed. Given the dashboard's panels, a rename or a removal first
// lists the places that read the name; a rename rewrites the ones left ticked in the same change.
export default function VariablesEditor({ variables, onChange, cluster, doc, row, onOpenChange }: { variables: Variable[]; onChange: (vars: Variable[], parts?: RenamedParts) => void; cluster: string; doc?: VariableDoc; row?: number; onOpenChange?: (open: boolean) => void }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [picking, setPicking] = useState(false)
  const [impact, setImpact] = useState<{ mode: 'rename' | 'remove'; index: number; next?: Variable; uses: Use[] } | null>(null)
  // a window of the tab is open, with text typed into it: the editor holds its version on it
  const windowOpen = editing !== null || impact !== null || picking
  useEffect(() => {
    onOpenChange?.(windowOpen)
    return () => onOpenChange?.(false)
  }, [windowOpen]) // eslint-disable-line react-hooks/exhaustive-deps -- told when a window opens or closes
  const names = variables.map((v) => v.name)
  // `row` says these are the variables of that row of the layout, not the dashboard's own
  const usesOf = (name: string, index: number) => (doc ? variableUses(name, { ...doc, variables: row === undefined ? variables : (doc.variables ?? []) }, row === undefined ? undefined : { row, index }) : [])

  return (
    <div className="flex flex-col gap-3" data-testid="variables-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.variables.hint')}</p>
        <div className="flex flex-wrap items-center gap-2">
          {/* a row's and a tab's own variables take no library variable */}
          {row === undefined && (
            <ActionButton onClick={() => setPicking(true)} data-testid="variable-add-library">
              {t('dashboards.libraryVariables.add')}
            </ActionButton>
          )}
          <ActionButton prefixIcon={<Plus aria-hidden className="h-4 w-4" />} onClick={() => setEditing('new')} data-testid="variable-add">
            {t('dashboards.edit.variables.add')}
          </ActionButton>
        </div>
      </div>
      <Card padding="none" scrollX>
        <Table data-list-bounded="" data-testid="variables-table">
          <caption className="sr-only">{t('dashboards.variables.label')}</caption>
          <TableHead>
            <tr className="text-left">
              <Th scope="col">{t('dashboards.edit.variables.name')}</Th>
              <Th scope="col">{t('dashboards.edit.variables.kind')}</Th>
              <Th scope="col">{t('dashboards.edit.variables.label')}</Th>
              <Th scope="col"><span className="sr-only">{t('dashboards.edit.actions')}</span></Th>
            </tr>
          </TableHead>
          <TableBody divided={false}>
            {variables.map((v, i) => (
              <tr key={`${v.name}-${i}`} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="variable-row">
                <td className="px-4 py-2 font-mono text-xs">
                  {v.name}
                  {v.libraryVariable && (
                    <Badge className="ml-2 font-sans" title={v.libraryVariable.missing ? t(v.libraryVariable.unread ? 'dashboards.libraryVariables.unread' : 'dashboards.libraryVariables.missing') : t('dashboards.libraryVariables.badge', { name: v.libraryVariable.name ?? v.name, count: v.libraryVariable.uses ?? 0 })} data-testid="variable-library-mark">
                      {t('dashboards.libraryVariables.mark')}
                    </Badge>
                  )}
                  {v.libraryVariable?.missing && <p className="mt-1 font-sans text-fg-warning-contrast" data-testid="variable-library-missing">{t(v.libraryVariable.unread ? 'dashboards.libraryVariables.unread' : 'dashboards.libraryVariables.missing')}</p>}
                </td>
                <td className="px-4 py-2 text-fg-neutral">{v.kind}</td>
                <td className="px-4 py-2 text-fg-neutral">{v.label || '-'}</td>
                <td className="px-4 py-2">
                  <div className="flex justify-end gap-1">
                    <IconButton size="tiny" disabled={i === 0} aria-label={t('dashboards.edit.variables.up', { name: v.name })} onClick={() => onChange(moveVariable(variables, i, -1))} data-testid="variable-up" icon={<ArrowUp aria-hidden className="h-3.5 w-3.5" />} />
                    <IconButton size="tiny" disabled={i === variables.length - 1} aria-label={t('dashboards.edit.variables.down', { name: v.name })} onClick={() => onChange(moveVariable(variables, i, 1))} data-testid="variable-down" icon={<ArrowDown aria-hidden className="h-3.5 w-3.5" />} />
                    {/* one that was not filled in has no definition to edit or keep: it is only removed */}
                    {!v.libraryVariable?.missing && <IconButton size="tiny" aria-label={t('dashboards.edit.variables.edit', { name: v.name })} onClick={() => setEditing(i)} data-testid="variable-edit" icon={<Pencil aria-hidden className="h-3.5 w-3.5" />} />}
                    {v.libraryVariable && !v.libraryVariable.missing && (
                      <ActionButton size="xsmall" aria-label={t('dashboards.libraryVariables.unlinkNamed', { name: v.name })} onClick={() => onChange(variables.map((x, j) => (j === i ? unlinkedVariable(x) : x)))} data-testid="variable-unlink">{t('dashboards.libraryVariables.unlink')}</ActionButton>
                    )}
                    <IconButton size="tiny" aria-label={t('dashboards.edit.variables.remove', { name: v.name })} onClick={() => { const uses = usesOf(v.name, i); if (uses.length > 0) setImpact({ mode: 'remove', index: i, uses }); else onChange(variables.filter((_, j) => j !== i)) }} data-testid="variable-remove" icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
                  </div>
                </td>
              </tr>
            ))}
            {variables.length === 0 && <tr><td colSpan={4}><ResultSection size="small" title={t('common.none', 'None')} /></td></tr>}
          </TableBody>
        </Table>
      </Card>
      {editing !== null && (() => {
        const Editor = typeof editing === 'number' && variables[editing].libraryVariable ? LinkedVariableEditor : VariableEditor
        return (
        <Editor
          variable={editing === 'new' ? undefined : variables[editing]}
          otherNames={names.filter((_, i) => i !== editing)}
          laterNames={typeof editing === 'number' ? names.slice(editing + 1) : []}
          cluster={cluster}
          library={row === undefined}
          onUnlink={typeof editing === 'number' ? () => { onChange(variables.map((x, j) => (j === editing ? unlinkedVariable(x) : x))); setEditing(null) } : undefined}
          onClose={() => setEditing(null)}
          onApply={(v) => {
            if (typeof editing === 'number' && v.name !== variables[editing].name) {
              const uses = usesOf(variables[editing].name, editing)
              if (uses.length > 0) {
                setImpact({ mode: 'rename', index: editing, next: v, uses })
                setEditing(null)
                return
              }
            }
            onChange(editing === 'new' ? [...variables, v] : variables.map((x, i) => (i === editing ? v : x)))
            setEditing(null)
          }}
        />
        )
      })()}
      {picking && (
        <LibraryVariablePicker
          cluster={cluster}
          names={names}
          onClose={() => setPicking(false)}
          onPick={(v) => { onChange([...variables, v]); setPicking(false) }}
        />
      )}
      <VariableDeps variables={variables} />
      {impact && doc && (
        <VariableImpactDialog
          mode={impact.mode}
          name={variables[impact.index].name}
          to={impact.next?.name}
          uses={impact.uses}
          onClose={() => setImpact(null)}
          onConfirm={(chosen) => {
            if (impact.mode === 'remove') onChange(variables.filter((_, j) => j !== impact.index))
            else if (impact.next) {
              const swapped = variables.map((x, i) => (i === impact.index ? (impact.next as Variable) : x))
              if (row === undefined) {
                const out = renameUses(impact.uses, chosen, variables[impact.index].name, impact.next.name, { ...doc, variables: swapped })
                onChange(out.variables, { panels: out.panels, layout: out.layout, links: out.links, annotations: out.annotations })
              } else {
                const out = renameUses(impact.uses, chosen, variables[impact.index].name, impact.next.name, { ...doc, variables: doc.variables ?? [], layout: withRowVariables(doc.layout, row, swapped) })
                onChange(out.layout.rows?.[row]?.variables ?? [], { panels: out.panels, layout: out.layout, links: out.links, variables: out.variables, annotations: out.annotations })
              }
            }
            setImpact(null)
          }}
        />
      )}
    </div>
  )
}
