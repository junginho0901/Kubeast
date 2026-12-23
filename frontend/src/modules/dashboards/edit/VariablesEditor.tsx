import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react'

import type { Variable } from '../model'
import { moveVariable } from './draft'
import { iconButtonClass } from './formText'
import VariableEditor from './VariableEditor'
import VariableImpactDialog from './VariableImpactDialog'
import VariableDeps from './VariableDeps'
import { renameUses, variableUses, withRowVariables, type DocParts, type Use } from './variableImpact'

// the parts of the dashboard a rename may rewrite
// (the dashboard's own variables too, which a row's rename reports back since this editor holds the row's list)
export type RenamedParts = Pick<DocParts, 'panels' | 'layout' | 'links'> & { variables?: Variable[] }

// The variables tab: the dashboard's variables in the order they are worked out (each may name the ones before it),
// moved up and down with buttons, added, edited and removed. Given the dashboard's panels, a rename or a removal first
// lists the places that read the name; a rename rewrites the ones left ticked in the same change.
export default function VariablesEditor({ variables, onChange, cluster, doc, row, onOpenChange }: { variables: Variable[]; onChange: (vars: Variable[], parts?: RenamedParts) => void; cluster: string; doc?: RenamedParts; row?: number; onOpenChange?: (open: boolean) => void }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [impact, setImpact] = useState<{ mode: 'rename' | 'remove'; index: number; next?: Variable; uses: Use[] } | null>(null)
  // a window of the tab is open, with text typed into it: the editor holds its version on it
  const windowOpen = editing !== null || impact !== null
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
        <p className="text-xs text-slate-400">{t('dashboards.edit.variables.hint')}</p>
        <button type="button" className="btn btn-primary flex items-center gap-2 text-sm" onClick={() => setEditing('new')} data-testid="variable-add">
          <Plus aria-hidden className="h-4 w-4" />
          {t('dashboards.edit.variables.add')}
        </button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-700 bg-slate-800">
        <table className="w-full text-sm" data-list-bounded="" data-testid="variables-table">
          <caption className="sr-only">{t('dashboards.variables.label')}</caption>
          <thead className="text-slate-400">
            <tr className="text-left">
              <th scope="col" className="px-4 py-2">{t('dashboards.edit.variables.name')}</th>
              <th scope="col" className="px-4 py-2">{t('dashboards.edit.variables.kind')}</th>
              <th scope="col" className="px-4 py-2">{t('dashboards.edit.variables.label')}</th>
              <th scope="col" className="px-4 py-2"><span className="sr-only">{t('dashboards.edit.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {variables.map((v, i) => (
              <tr key={`${v.name}-${i}`} className="border-t border-slate-700 text-ink" data-testid="variable-row">
                <td className="px-4 py-2 font-mono text-xs">{v.name}</td>
                <td className="px-4 py-2 text-ink">{v.kind}</td>
                <td className="px-4 py-2 text-ink">{v.label || '-'}</td>
                <td className="px-4 py-2">
                  <div className="flex justify-end gap-1">
                    <button type="button" className={iconButtonClass} disabled={i === 0} aria-label={t('dashboards.edit.variables.up', { name: v.name })} onClick={() => onChange(moveVariable(variables, i, -1))} data-testid="variable-up">
                      <ArrowUp aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={iconButtonClass} disabled={i === variables.length - 1} aria-label={t('dashboards.edit.variables.down', { name: v.name })} onClick={() => onChange(moveVariable(variables, i, 1))} data-testid="variable-down">
                      <ArrowDown aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.variables.edit', { name: v.name })} onClick={() => setEditing(i)} data-testid="variable-edit">
                      <Pencil aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.variables.remove', { name: v.name })} onClick={() => { const uses = usesOf(v.name, i); if (uses.length > 0) setImpact({ mode: 'remove', index: i, uses }); else onChange(variables.filter((_, j) => j !== i)) }} data-testid="variable-remove">
                      <Trash2 aria-hidden className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {variables.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-400">{t('common.none', 'None')}</td></tr>}
          </tbody>
        </table>
      </div>
      {editing !== null && (
        <VariableEditor
          variable={editing === 'new' ? undefined : variables[editing]}
          otherNames={names.filter((_, i) => i !== editing)}
          laterNames={typeof editing === 'number' ? names.slice(editing + 1) : []}
          cluster={cluster}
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
                onChange(out.variables, { panels: out.panels, layout: out.layout, links: out.links })
              } else {
                const out = renameUses(impact.uses, chosen, variables[impact.index].name, impact.next.name, { ...doc, variables: doc.variables ?? [], layout: withRowVariables(doc.layout, row, swapped) })
                onChange(out.layout.rows?.[row]?.variables ?? [], { panels: out.panels, layout: out.layout, links: out.links, variables: out.variables })
              }
            }
            setImpact(null)
          }}
        />
      )}
    </div>
  )
}
