import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Plus, Trash2 } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Accordion } from '@/components/ui/Accordion'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { TextField } from '@/components/ui/TextField'
import type { AutoGrid, ShowCondition, ShowRule, Spec } from '../model'
import { FieldSelect, Toggle } from './controls'
import { Field } from './fields'
import {
  autoProblems, blankCondition, blankRule, cleanQuestions, newAutoGrid, ruleProblems, setPanelShow, setQuestions, setRowAuto, setRowQuestions, setRowShow, setRowTab, setRowVariables, setTopAuto,
  QUESTION_CHARS_MAX, QUESTIONS_MAX, SHOW_CONDITIONS_MAX, structureProblems, variableNames,
} from './structureEdit'
import VariablesEditor from './VariablesEditor'
import { Divider } from '@/components/ui/Divider'

const choice = (t: TFunction, base: string, values: string[]) => values.map((v) => ({ value: v, label: t(`${base}.${v}`) }))

// A show rule's editor: the rule is on or off, then "show / hide when all / any of these hold" and its conditions.
function ShowRuleEditor({ rule, names, onChange, testId }: { rule: ShowRule | undefined; names: string[]; onChange: (r: ShowRule | undefined) => void; testId: string }) {
  const { t } = useTranslation()
  const problems = rule ? ruleProblems(rule, names) : []
  const setCondition = (i: number, c: ShowCondition) => rule && onChange({ ...rule, conditions: rule.conditions.map((x, j) => (j === i ? c : x)) })
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <Toggle on={!!rule} onChange={(on) => onChange(on ? blankRule(names) : undefined)} testId={`${testId}-on`}>{t('dashboards.edit.structure.rule')}</Toggle>
      {rule && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('dashboards.edit.structure.visibility')}>
              {(ids) => <FieldSelect ids={ids} value={rule.visibility || 'show'} onChange={(visibility) => onChange({ ...rule, visibility })} options={choice(t, 'dashboards.edit.structure.visibilityName', ['show', 'hide'])} />}
            </Field>
            <Field label={t('dashboards.edit.structure.match')}>
              {(ids) => <FieldSelect ids={ids} value={rule.match || 'and'} onChange={(match) => onChange({ ...rule, match })} options={choice(t, 'dashboards.edit.structure.matchName', ['and', 'or'])} />}
            </Field>
          </div>
          {rule.conditions.map((c, i) => {
            const bad = problems.find((p) => p.at === i)
            return (
              <Card key={i} padding="sm" className="flex flex-col gap-2" data-testid="show-condition">
                <div className="flex items-end gap-2">
                  <Field label={t('dashboards.edit.structure.condition')} className="flex-1">
                    {(ids) => <FieldSelect ids={ids} value={c.kind} onChange={(kind) => setCondition(i, blankCondition(kind, names))} options={choice(t, 'dashboards.edit.structure.conditionName', ['variable', 'timeRangeSize', 'data'])} />}
                  </Field>
                  <IconButton size="tiny" aria-label={t('dashboards.edit.structure.removeCondition')} onClick={() => onChange({ ...rule, conditions: rule.conditions.filter((_, j) => j !== i) })} data-testid="show-condition-remove" icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
                </div>
                {c.kind === 'variable' && (
                  <div className="grid grid-cols-3 gap-2">
                    <Field label={t('dashboards.edit.structure.variable')} problem={bad?.code === 'variable' ? t('dashboards.edit.structure.problem.variable') : undefined}>
                      {(ids) => <FieldSelect ids={ids} value={c.variable ?? ''} onChange={(variable) => setCondition(i, { ...c, variable })} options={names.map((n) => ({ value: n, label: n }))} placeholder={t('dashboards.edit.structure.pickVariable')} />}
                    </Field>
                    <Field label={t('dashboards.edit.structure.operator')}>
                      {(ids) => <FieldSelect ids={ids} value={c.operator || 'equals'} onChange={(operator) => setCondition(i, { ...c, operator })} options={choice(t, 'dashboards.edit.structure.operatorName', ['equals', 'notEquals', 'matches', 'notMatches'])} />}
                    </Field>
                    <Field label={t('dashboards.edit.structure.value')} problem={bad?.code === 'pattern' ? t('dashboards.edit.structure.problem.pattern') : undefined}>
                      {(ids) => <TextField {...ids} value={c.value ?? ''} onChange={(e) => setCondition(i, { ...c, value: e.target.value })} className="w-full min-w-0" />}
                    </Field>
                  </div>
                )}
                {c.kind === 'timeRangeSize' && (
                  <Field label={t('dashboards.edit.structure.shorterThan')} hint={t('dashboards.edit.structure.durationHint')} problem={bad?.code === 'duration' ? t('dashboards.edit.structure.problem.duration') : undefined}>
                    {(ids) => <TextField {...ids} value={c.value ?? ''} onChange={(e) => setCondition(i, { ...c, value: e.target.value })} className="w-full min-w-0" />}
                  </Field>
                )}
                {c.kind === 'data' && (
                  <Field label={t('dashboards.edit.structure.dataIs')} hint={t('dashboards.edit.structure.dataHint')}>
                    {(ids) => <FieldSelect ids={ids} value={c.hasData === false ? 'none' : 'has'} onChange={(v) => setCondition(i, { ...c, hasData: v === 'has' })} options={choice(t, 'dashboards.edit.structure.dataName', ['has', 'none'])} />}
                  </Field>
                )}
              </Card>
            )
          })}
          {problems.some((p) => p.at === -1) && <p role="alert" className="text-xs text-fg-critical">{t('dashboards.edit.structure.problem.none')}</p>}
          <ActionButton size="xsmall" className="w-fit" disabled={rule.conditions.length >= SHOW_CONDITIONS_MAX} onClick={() => onChange({ ...rule, conditions: [...rule.conditions, blankCondition('variable', names)] })} data-testid="show-condition-add" prefixIcon={<Plus aria-hidden className="h-3.5 w-3.5" />}>
            {t('dashboards.edit.structure.addCondition')}
          </ActionButton>
        </>
      )}
    </div>
  )
}

// An auto grid's settings: off keeps the 24-column grid, on takes Grafana 13's defaults (3 columns, standard widths and heights).
function AutoGridEditor({ auto, onChange, testId }: { auto: AutoGrid | undefined; onChange: (a: AutoGrid | undefined) => void; testId: string }) {
  const { t } = useTranslation()
  const bad = auto ? autoProblems(auto) : []
  const num = (text: string) => (text.trim() === '' ? undefined : Number(text))
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <Toggle on={!!auto} onChange={(on) => onChange(on ? newAutoGrid() : undefined)} hint={t('dashboards.edit.structure.autoHint')} testId={`${testId}-on`}>{t('dashboards.edit.structure.auto')}</Toggle>
      {auto && (
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('dashboards.edit.structure.maxColumns')} problem={bad.includes('columns') ? t('dashboards.edit.structure.problem.columns') : undefined}>
            {(ids) => <TextField {...ids} inputMode="numeric" value={auto.maxColumns ?? ''} onChange={(e) => onChange({ ...auto, maxColumns: num(e.target.value) })} className="w-full min-w-0" />}
          </Field>
          <Field label={t('dashboards.edit.structure.fillScreen')}>
            {() => <Toggle on={!!auto.fillScreen} onChange={(fillScreen) => onChange({ ...auto, fillScreen })}>{t('dashboards.edit.structure.fillScreenOn')}</Toggle>}
          </Field>
          <Field label={t('dashboards.edit.structure.columnWidth')} problem={bad.includes('width') ? t('dashboards.edit.structure.problem.width') : undefined}>
            {(ids) => (
              <div className="flex gap-2">
                <FieldSelect ids={ids} value={auto.columnWidthMode || 'standard'} onChange={(columnWidthMode) => onChange({ ...auto, columnWidthMode })} options={choice(t, 'dashboards.edit.structure.widthName', ['narrow', 'standard', 'wide', 'custom'])} />
                {auto.columnWidthMode === 'custom' && <TextField inputMode="numeric" aria-label={t('dashboards.edit.structure.pixels')} value={auto.columnWidth ?? ''} onChange={(e) => onChange({ ...auto, columnWidth: num(e.target.value) })} className="w-full min-w-0" />}
              </div>
            )}
          </Field>
          <Field label={t('dashboards.edit.structure.rowHeight')} problem={bad.includes('height') ? t('dashboards.edit.structure.problem.height') : undefined}>
            {(ids) => (
              <div className="flex gap-2">
                <FieldSelect ids={ids} value={auto.rowHeightMode || 'standard'} onChange={(rowHeightMode) => onChange({ ...auto, rowHeightMode })} options={choice(t, 'dashboards.edit.structure.heightName', ['short', 'standard', 'tall', 'custom'])} />
                {auto.rowHeightMode === 'custom' && <TextField inputMode="numeric" aria-label={t('dashboards.edit.structure.pixels')} value={auto.rowHeight ?? ''} onChange={(e) => onChange({ ...auto, rowHeight: num(e.target.value) })} className="w-full min-w-0" />}
              </div>
            )}
          </Field>
        </div>
      )}
    </div>
  )
}

// The questions an author leaves for readers: each is a chip on the view that asks the AI once.
function QuestionsEditor({ questions, onChange, testId }: { questions: string[]; onChange: (q: string[]) => void; testId: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <p className="text-xs font-semibold text-fg-neutral">{t('dashboards.edit.structure.questions')}</p>
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.structure.questionsHint', { max: QUESTIONS_MAX })}</p>
      {questions.map((q, i) => (
        <div key={i} className="flex items-center gap-2">
          <TextField value={q} maxLength={QUESTION_CHARS_MAX} aria-label={t('dashboards.edit.structure.question', { n: i + 1 })} onChange={(e) => onChange(questions.map((x, j) => (j === i ? e.target.value : x)))} className="w-full min-w-0" />
          <IconButton size="tiny" aria-label={t('dashboards.edit.structure.removeQuestion', { n: i + 1 })} onClick={() => onChange(questions.filter((_, j) => j !== i))} icon={<Trash2 aria-hidden className="h-4 w-4" />} />
        </div>
      ))}
      {questions.length < QUESTIONS_MAX && (
        <ActionButton size="xsmall" className="self-start" onClick={() => onChange([...questions, ''])} data-testid={`${testId}-add`} prefixIcon={<Plus aria-hidden className="h-3 w-3" />}>
          {t('dashboards.edit.structure.addQuestion')}
        </ActionButton>
      )}
    </div>
  )
}

/**
 * The structure of a dashboard that Grafana 13 added to the grid, edited on the screen: the panels above the first row and
 * each row or tab (turn a row into a tab, an auto grid, a show rule, the section's own variables), and a show rule per panel.
 * It works on a copy of the spec; Apply hands the copy to the draft, and nothing reaches the service before Save.
 */
export default function StructureEditor({ spec, cluster, onApply, onClose }: { spec: Spec; cluster: string; onApply: (spec: Spec) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<Spec>(spec)
  const [tried, setTried] = useState(false)
  const [panelKey, setPanelKey] = useState('')
  const names = useMemo(() => variableNames(draft), [draft])
  const problems = structureProblems(draft)
  const rows = draft.layout.rows ?? []
  const withRule = Object.entries(draft.panels).filter(([, p]) => p.show)
  const panelChoices = Object.entries(draft.panels).map(([key, p]) => ({ value: key, label: p.title ? `${p.title} (${key})` : key }))
  const apply = () => {
    setTried(true)
    if (problems.length === 0) onApply(cleanQuestions(draft))
  }
  return (
    <Dialog
      size="md"
      body="scroll"
      title={t('dashboards.edit.structure.title')}
      onClose={onClose}
      testId="structure-editor"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton size="small" variant="brandSolid" onClick={apply} data-testid="structure-apply">{t('dashboards.edit.apply')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2">
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.structure.intro')}</p>
        {tried && problems.length > 0 && <p role="alert" className="text-xs text-fg-critical" data-testid="structure-problems">{t('dashboards.edit.fixFields', { count: problems.length })}</p>}

        <Accordion defaultOpen title={t('dashboards.edit.structure.top')}>
          <div>
            <Divider className="mb-3" />
            <AutoGridEditor auto={draft.layout.auto} onChange={(a) => setDraft((s) => setTopAuto(s, a))} testId="structure-top-auto" />
          </div>
        </Accordion>

        <Accordion open={!!draft.questions?.length || undefined} title={t('dashboards.edit.structure.dashboardQuestions')}>
          <div>
            <Divider className="mb-3" />
            <QuestionsEditor questions={draft.questions ?? []} onChange={(q) => setDraft((s) => setQuestions(s, q))} testId="structure-questions" />
          </div>
        </Accordion>

        {rows.length === 0 && <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.structure.noRows')}</p>}
        {rows.map((row, i) => (
          <Accordion
            key={i}
            data-testid="structure-row"
            title={(
              <>
                {row.title || t('dashboards.view.row')}
                <span className="ml-2 text-xs text-fg-neutral-muted">{[row.tab ? t('dashboards.edit.structure.isTab') : '', row.auto ? t('dashboards.edit.structure.auto') : '', row.show ? t('dashboards.edit.structure.rule') : '', row.variables?.length ? t('dashboards.edit.structure.variablesCount', { count: row.variables.length }) : ''].filter(Boolean).join(' · ')}</span>
              </>
            )}
          >
            <div className="flex flex-col gap-4">
              <Divider />
              <Toggle on={!!row.tab} onChange={(on) => setDraft((s) => setRowTab(s, i, on))} hint={t('dashboards.edit.structure.tabHint')} testId="structure-row-tab">{t('dashboards.edit.structure.asTab')}</Toggle>
              <AutoGridEditor auto={row.auto} onChange={(a) => setDraft((s) => setRowAuto(s, i, a))} testId="structure-row-auto" />
              <ShowRuleEditor rule={row.show} names={names} onChange={(r) => setDraft((s) => setRowShow(s, i, r))} testId="structure-row-show" />
              <QuestionsEditor questions={row.questions ?? []} onChange={(q) => setDraft((s) => setRowQuestions(s, i, q))} testId="structure-row-questions" />
              <div className="flex flex-col gap-1">
                <p className="text-xs font-semibold text-fg-neutral">{t('dashboards.edit.structure.sectionVariables')}</p>
                <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.structure.sectionVariablesHint')}</p>
                <VariablesEditor
                  variables={row.variables ?? []}
                  cluster={cluster}
                  row={i}
                  doc={{ panels: draft.panels, layout: draft.layout, links: draft.links, variables: draft.variables }}
                  onChange={(vars, parts) => setDraft((s) => (parts ? { ...s, panels: parts.panels, layout: parts.layout, ...(s.links ? { links: parts.links ?? s.links } : {}), ...(s.variables ? { variables: parts.variables ?? s.variables } : {}) } : setRowVariables(s, i, vars)))}
                />
              </div>
            </div>
          </Accordion>
        ))}

        <Accordion
          open={withRule.length > 0 || undefined}
          title={<>{t('dashboards.edit.structure.panels')}<span className="ml-2 text-xs text-fg-neutral-muted">{t('dashboards.edit.structure.panelsCount', { count: withRule.length })}</span></>}
        >
          <div className="flex flex-col gap-3">
            <Divider />
            <Field label={t('dashboards.edit.structure.pickPanel')}>
              {(ids) => <FieldSelect ids={ids} value={panelKey} onChange={setPanelKey} options={panelChoices} placeholder={t('dashboards.edit.structure.pickPanelPlaceholder')} testId="structure-panel-pick" />}
            </Field>
            {panelKey && draft.panels[panelKey] && (
              <ShowRuleEditor rule={draft.panels[panelKey].show} names={names} onChange={(r) => setDraft((s) => setPanelShow(s, panelKey, r))} testId="structure-panel-show" />
            )}
            {withRule.length > 0 && (
              <ul className="flex flex-col gap-1" data-testid="structure-panels-with-rule">
                {withRule.map(([key, p]) => (
                  <li key={key} className="flex items-center justify-between gap-2 text-xs text-fg-neutral">
                    <LinkButton className="truncate text-left" onClick={() => setPanelKey(key)}>{p.title || key}</LinkButton>
                    <ActionButton size="xsmall" variant="criticalWeak" onClick={() => setDraft((s) => setPanelShow(s, key, undefined))}>{t('dashboards.edit.structure.removeRule')}</ActionButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Accordion>
      </div>
    </Dialog>
  )
}
