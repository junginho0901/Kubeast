import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Select, { type SelectOption } from '@/components/ui/Select'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { ActionFailure } from '@/components/ActionFailure'
import { getModelLabel } from '@/constants/modelCatalog'
import { api, type ChosenUse, type ModelConfigResponse, type ModelUseState } from '@/services/api'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'
import { linesOf, type Tr } from './perUse'

const LABEL: Record<ChosenUse, string> = {
  investigation: 'Alert investigations',
  investigate_now: 'Investigate now',
  optimization: 'Optimization explanation',
  cause_conclusion: 'Cause conclusion',
}
// The choice each use runs on without one, as the server picks it (model_uses.py).
const AS_BEFORE: Record<ChosenUse, string> = {
  investigation: 'Active model',
  investigate_now: 'Same as alert investigations',
  optimization: 'Active model',
  cause_conclusion: 'The model that read',
}

// Which model answers the uses that have none of their own until one is chosen here. The chat's is Activate on a card
// below, the floating assistant's and the history summaries' is the economy tier in a model's form.
export default function ModelUses({ configs }: { configs: ModelConfigResponse[] }) {
  const { t } = useTranslation()
  const tr: Tr = (key, fb, o) => t(key, { defaultValue: fb, ...o })
  const qc = useQueryClient()
  const confirm = useConfirm()
  const uses = useQuery({ queryKey: ['model-configs', 'uses'], queryFn: () => api.listModelUses() })
  const choose = useMutation({
    onMutate: () => clearDone(),
    mutationFn: ({ use, configId }: { use: ChosenUse; configId: number | null }) => api.setModelUse(use, configId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['model-configs'] }), // the cards' "Used for" too
  })
  if (uses.isPending) return null

  const label = (use: ChosenUse) => tr(`admin.aiModels.use.${use}`, LABEL[use])
  const asBefore = (use: ChosenUse) => tr(`admin.aiModels.perUse.asBefore.${use}`, AS_BEFORE[use])

  const options = (u: ModelUseState): SelectOption[] => [
    { value: '', label: asBefore(u.use), testId: `model-use-${u.use}-none` },
    ...configs
      .filter((c) => c.enabled || c.id === u.choice?.id)
      .map((c) => ({ value: String(c.id), label: c.name, listHint: getModelLabel(c.provider, c.model), disabled: !c.enabled, testId: `model-use-${u.use}-${c.id}` })),
  ]

  const pick = async (u: ModelUseState, value: string) => {
    const configId = value ? Number(value) : null
    if (configId === (u.choice?.id ?? null)) return
    const name = configId === null ? u.chart_model || asBefore(u.use) : configs.find((c) => c.id === configId)?.name
    // it changes where the use's data goes and what it costs: say so before it runs
    const ok = await confirm({
      title: tr('admin.aiModels.perUse.confirmTitle', 'Change the model'),
      message: configId === null
        ? tr('admin.aiModels.perUse.confirmClear', 'Take away the choice for {{use}}? After that it runs on: {{name}}.', { use: label(u.use), name })
        : tr('admin.aiModels.perUse.confirmChoose', 'Use "{{name}}" for {{use}}? What it reads then goes to that model, at that model\'s price.', { use: label(u.use), name }),
      confirmLabel: tr('admin.aiModels.perUse.confirm', 'Change'),
    })
    if (ok) choose.mutate({ use: u.use, configId }, { onSuccess: () => announceDone(window.location.pathname, 'admin.aiModels.perUse.chosen', '{{use}}: {{model}}', { useKey: u.use, use: LABEL[u.use], model: name }) })
  }

  return (
    <Card className="min-w-0 space-y-5" data-testid="model-uses">
      <div>
        <h2 className="text-section-title text-fg-neutral">{tr('admin.aiModels.perUse.title', 'Which model answers')}</h2>
        <p className="mt-1 text-sm leading-relaxed text-fg-neutral-muted">
          {tr('admin.aiModels.perUse.intro', 'The chat runs on the active model, and the floating assistant and history summaries on an economy one when there is one. Choose a model for the rest here.')}
        </p>
        <p className="mt-1 text-sm leading-relaxed text-fg-neutral-muted" data-testid="model-uses-stronger">
          {tr('admin.aiModels.perUse.stronger', 'Finding the cause of a hard problem goes better with a stronger model. It is slower and more expensive.')}
        </p>
      </div>
      {uses.isError && !uses.data ? (
        <ResultSection size="small" tone="critical" data-testid="model-uses-error" title={tr('admin.aiModels.perUse.readFailed', 'Could not read which model answers: {{reason}}', { reason: failureText(uses.error) })} />
      ) : (
        <div className="grid divide-y divide-stroke-neutral-muted lg:grid-cols-4 lg:divide-x lg:divide-y-0">
          {uses.data?.map((u) => (
            <div key={u.use} className="min-w-0 py-4 first:pt-0 last:pb-0 lg:px-5 lg:py-0 lg:first:pl-0 lg:last:pr-0" data-testid={`model-use-${u.use}`}>
              {u.chart_model ? (
                <Select
                  label={label(u.use)}
                  options={[{ value: 'chart', label: tr('admin.aiModels.perUse.fromChart', 'Set in the chart: {{name}}', { name: u.chart_model }) }]}
                  value="chart"
                  onChange={() => {}}
                  disabled
                  wrap
                  testId={`model-use-${u.use}-select`}
                />
              ) : (
                <Select
                  label={label(u.use)}
                  options={options(u)}
                  value={u.choice ? String(u.choice.id) : ''}
                  onChange={(value) => void pick(u, value)}
                  placeholder={u.choice?.name}
                  disabled={choose.isPending}
                  wrap
                  testId={`model-use-${u.use}-select`}
                />
              )}
              {linesOf(u, tr).map((line) => (
                <p key={line.text} className={`mt-2 text-xs leading-relaxed break-words ${line.problem ? 'text-fg-warning-contrast' : 'text-fg-neutral-muted'}`}>{line.text}</p>
              ))}
              {u.chart_model && u.choice && (
                // the locked field does not show it, and it answers again once the chart names no model, a disabled one not then either
                <div className="mt-2 flex items-start justify-end gap-2 text-xs" data-testid={`model-use-${u.use}-kept`}>
                  {u.choice.enabled && (
                    <span className="min-w-0 flex-1 break-words text-fg-warning-contrast">
                      {tr('admin.aiModels.perUse.kept', '"{{name}}" is chosen here and applies once the chart names no model.', { name: u.choice.name })}
                    </span>
                  )}
                  <ActionButton size="xsmall" className="shrink-0" disabled={choose.isPending} onClick={() => void pick(u, '')} data-testid={`model-use-${u.use}-take-away`}>
                    {tr('admin.aiModels.perUse.takeAway', 'Take away')}
                  </ActionButton>
                </div>
              )}
              {choose.variables?.use === u.use && <ActionFailure error={choose.error} action="change" testId={`model-use-${u.use}-error`} className="mt-1" />}
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
