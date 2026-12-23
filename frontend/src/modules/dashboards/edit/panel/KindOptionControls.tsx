import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { PanelForm } from '../draft'
import { FieldSelect, Toggle } from '../controls'
import { Field, type FieldIds } from '../fields'
import { inputClass } from '../formText'
import { isActive, optionsBag, rawIn, shownValue, typedNumber, valueToWrite, withOption, type OptionDef } from './optionTable'

// The controls of one group of a panel kind's options (legend, tooltip, draw style, axes, …), made from the table in
// optionTable.ts. A control reads the option where the panel keeps it and writes it back there, writing nothing for
// the value the drawing takes anyway, and says in dimmed words what it takes while nothing is written. A value an
// imported file holds that the control has no choice for stays as a kept choice.

// A number option's box keeps the letters typed while it has focus, so "-5" and "0.5" can be typed a letter at a time;
// what is written is decided by typedNumber, and the range is applied when the box is left.
function NumberBox({ ids, def, shown, disabled, placeholder, write, testId }: { ids: FieldIds; def: OptionDef; shown: string; disabled: boolean; placeholder: string; write: (v: unknown) => void; testId: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      {...ids}
      type="text"
      inputMode="decimal"
      disabled={disabled}
      value={draft ?? shown}
      placeholder={placeholder}
      onChange={(e) => {
        setDraft(e.target.value)
        const r = typedNumber(def, e.target.value)
        if (!r.hold) write(r.write)
      }}
      onBlur={() => {
        if (draft !== null) write(valueToWrite(def, draft))
        setDraft(null)
      }}
      className={inputClass}
      data-testid={testId}
    />
  )
}

// A list of names typed as one text ("a, b"): the box keeps what is typed while it has focus, the list written is the names between the commas.
function NamesBox({ ids, shown, disabled, placeholder, write, testId }: { ids: FieldIds; shown: string; disabled: boolean; placeholder: string; write: (v: string) => void; testId: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      {...ids}
      type="text"
      disabled={disabled}
      value={draft ?? shown}
      placeholder={placeholder}
      onChange={(e) => { setDraft(e.target.value); write(e.target.value) }}
      onBlur={() => setDraft(null)}
      className={inputClass}
      data-testid={testId}
    />
  )
}

export default function KindOptions({ form, defs, update }: { form: PanelForm; defs: OptionDef[]; update: (change: Partial<PanelForm>) => void }) {
  const { t } = useTranslation()
  const bag = optionsBag(form.options)
  const rawOf = (def: OptionDef) => rawIn(form, def)
  const write = (def: OptionDef, value: unknown) => {
    const change = withOption(form, def, value)
    if (change) update(change)
  }
  const label = (def: OptionDef) => t(`dashboards.edit.opt.${def.id}`)
  // A choice reads under its own option's key when the option has one (gauge.shape's "gauge" is Grafana's Arc), else by its value.
  const word = (v: string, id = '') => t(`dashboards.edit.optv.${id.replace('.', '_')}_${v}`, { defaultValue: t(`dashboards.edit.optv.${v}`) })
  return (
    <div className="flex flex-col gap-3">
      {defs.filter((def) => isActive(form, def)).map((def) => {
        const raw = rawOf(def)
        const shown = shownValue(def, raw)
        const off = def.home === 'options' && !bag
        const testId = `opt-${def.id}`
        if (def.type === 'bool') {
          return <Toggle key={def.id} on={shown as boolean} disabled={off} onChange={(on) => write(def, valueToWrite(def, on))} testId={testId}>{label(def)}</Toggle>
        }
        if (def.type === 'calcs') {
          const held = shown as string[]
          return (
            <Field key={def.id} label={label(def)} hint={held.length === 0 ? t('dashboards.edit.wb.autoValue', { value: t(`dashboards.edit.opt.${def.id}Empty`, { defaultValue: def.fallback === '' ? t('dashboards.edit.optv.none') : word(String(def.fallback)) }) }) : undefined}>
              {() => (
                <div className="flex flex-wrap gap-1" role="group" aria-label={label(def)} data-testid={testId}>
                  {[...new Set([...(def.choices ?? []), ...held])].map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={held.includes(c)}
                      disabled={off}
                      onClick={() => write(def, valueToWrite(def, held.includes(c) ? held.filter((x) => x !== c) : [...held, c]))}
                      className="min-h-8 rounded-lg border border-control bg-slate-700 px-2.5 text-xs text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400 disabled:opacity-50 aria-pressed:bg-slate-600 aria-pressed:text-ink"
                      data-testid={`${testId}-${c}`}
                    >
                      {word(c)}
                    </button>
                  ))}
                </div>
              )}
            </Field>
          )
        }
        if (def.type === 'number') {
          return (
            <Field key={def.id} label={label(def)}>
              {(ids) => (
                <NumberBox
                  ids={ids}
                  def={def}
                  shown={shown as string}
                  disabled={off}
                  placeholder={t('dashboards.edit.wb.autoValue', { value: String(def.fallback === '' ? t('dashboards.edit.wb.auto') : def.fallback) })}
                  write={(v) => write(def, v)}
                  testId={testId}
                />
              )}
            </Field>
          )
        }
        if (def.type === 'names') {
          return (
            <Field key={def.id} label={label(def)} hint={t(`dashboards.edit.opt.${def.id}Hint`)}>
              {(ids) => <NamesBox ids={ids} shown={shown as string} disabled={off} placeholder={t('dashboards.edit.wb.autoValue', { value: t(`dashboards.edit.opt.${def.id}Empty`, { defaultValue: t('dashboards.edit.optv.allColumns') }) })} write={(v) => write(def, valueToWrite(def, v))} testId={testId} />}
            </Field>
          )
        }
        if (def.type === 'text') {
          return (
            <Field key={def.id} label={label(def)}>
              {(ids) => (
                <input
                  {...ids}
                  type="text"
                  disabled={off}
                  value={shown as string}
                  placeholder={t('dashboards.edit.wb.autoValue', { value: String(def.fallback === '' ? t('dashboards.edit.wb.auto') : def.fallback) })}
                  onChange={(e) => write(def, valueToWrite(def, e.target.value))}
                  className={inputClass}
                  data-testid={testId}
                />
              )}
            </Field>
          )
        }
        const choices = def.type === 'nullsGap' ? ['never', 'gap', 'always'] : def.choices ?? []
        const value = shown as string
        const kept = choices.includes(value) ? [] : [{ value, label: t('dashboards.edit.kept', { value }) }]
        return (
          <div key={def.id} className="flex flex-col gap-2">
            <Field label={label(def)} hint={def.type === 'nullsGap' ? t('dashboards.edit.opt.draw.nullsHint') : undefined}>
              {(ids) => (
                <FieldSelect
                  ids={ids}
                  value={value}
                  disabled={off}
                  onChange={(v) => write(def, def.type === 'nullsGap' ? valueToWrite(def, v, typeof raw === 'number' ? raw : undefined) : valueToWrite(def, v))}
                  options={[...choices.map((c) => ({ value: c, label: word(c, def.id) })), ...kept]}
                  testId={testId}
                />
              )}
            </Field>
            {def.type === 'nullsGap' && value === 'gap' && (
              <Field label={t('dashboards.edit.opt.draw.nullsGap')}>
                {(ids) => (
                  <input
                    {...ids}
                    type="text"
                    inputMode="numeric"
                    value={typeof raw === 'number' ? String(raw) : ''}
                    onChange={(e) => write(def, valueToWrite(def, 'gap', Number(e.target.value)))}
                    className={inputClass}
                    data-testid={`${testId}-gap`}
                  />
                )}
              </Field>
            )}
          </div>
        )
      })}
    </div>
  )
}
