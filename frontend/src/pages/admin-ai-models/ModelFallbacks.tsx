import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, X } from '@/components/ui/icons'
import Select from '@/components/ui/Select'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { ActionFailure } from '@/components/ActionFailure'
import { getModelLabel } from '@/constants/modelCatalog'
import { api, type ModelConfigResponse } from '@/services/api'
import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { useConfirm } from '@/services/confirm'
import { candidates, listsShown, moved, without } from './fallbacks'

// The model each model hands a call to when its provider refuses it (rate limit, unavailable, credit, key): in order,
// the first that answers. Drawn only where there are two enabled models to choose between.
export default function ModelFallbacks({ configs }: { configs: ModelConfigResponse[] }) {
  const { t } = useTranslation()
  const tr = (key: string, fb: string, o?: Record<string, unknown>) => t(key, { defaultValue: fb, ...o })
  const qc = useQueryClient()
  const confirm = useConfirm()
  const save = useMutation({
    onMutate: () => clearDone(),
    mutationFn: ({ id, ids }: { id: number; ids: number[] }) => api.setModelFallbacks(id, ids),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['model-configs'] }),
  })
  if (!listsShown(configs)) return null

  const byId = new Map(configs.map((c) => [c.id, c]))
  const change = (cfg: ModelConfigResponse, ids: number[]) =>
    save.mutate({ id: cfg.id, ids }, { onSuccess: () => announceDone(window.location.pathname, 'admin.aiModels.fallbacks.saved', '{{model}}: next models updated', { model: cfg.name }) })

  const add = async (cfg: ModelConfigResponse, value: string) => {
    const target = byId.get(Number(value))
    if (!target) return
    // what a failed call reads then goes to another model, at that model's price: say so before it runs
    const ok = await confirm({
      title: tr('admin.aiModels.fallbacks.confirmTitle', 'Add a next model'),
      message: tr('admin.aiModels.fallbacks.confirmAdd', 'When "{{name}}" refuses a call, send it to "{{next}}"? What the call holds then goes to that model, at that model\'s price.', { name: cfg.name, next: target.name }),
      confirmLabel: tr('admin.aiModels.fallbacks.confirm', 'Add'),
    })
    if (ok) change(cfg, [...(cfg.fallbacks ?? []), target.id])
  }

  return (
    <Card className="min-w-0 space-y-4" data-testid="model-fallbacks">
      <div>
        <h2 className="text-section-title text-fg-neutral">{tr('admin.aiModels.fallbacks.title', 'When a model fails')}</h2>
        <p className="mt-1 text-sm leading-relaxed text-fg-neutral-muted">
          {tr('admin.aiModels.fallbacks.intro', 'If a model\'s provider refuses a call, the call goes to the next model of its list, in order. This covers rate limit, unavailable, no credit and key refused. A request refused for what it holds is not sent on. A model that failed rests for 30 seconds to 5 minutes. Each server learns that for itself. With no list a model fails as it does without this.')}
        </p>
      </div>
      <div className="divide-y divide-stroke-neutral-muted">
        {configs.filter((c) => c.enabled).map((cfg) => {
          const list = cfg.fallbacks ?? []
          const options = candidates(configs, cfg)
          return (
            <div key={cfg.id} className="min-w-0 py-3 first:pt-0 last:pb-0" data-testid={`model-fallbacks-${cfg.id}`}>
              <div className="break-all text-sm font-semibold text-fg-neutral">{cfg.name}</div>
              {list.length === 0 ? (
                <p className="mt-1 text-xs text-fg-neutral-muted">{tr('admin.aiModels.fallbacks.none', 'No next model: a refused call fails.')}</p>
              ) : (
                <ol className="mt-2 space-y-1">
                  {list.map((id, i) => {
                    const next = byId.get(id)
                    return (
                      <li key={id} className="flex items-center gap-2 text-xs text-fg-neutral" data-testid={`model-fallbacks-${cfg.id}-item-${id}`}>
                        <span className="w-4 text-fg-neutral-subtle">{i + 1}</span>
                        <span className="min-w-0 flex-1 break-all">
                          {next?.name ?? `#${id}`}
                          {next && <code className="ml-2 text-fg-neutral-subtle">{getModelLabel(next.provider, next.model)}</code>}
                          {next && !next.enabled && <span className="ml-2 text-fg-warning-contrast">{tr('admin.aiModels.disabled', 'Disabled')}</span>}
                          {next?.provider === 'claude-code' && <span className="ml-2 text-fg-warning-contrast">{tr('admin.aiModels.fallbacks.textOnly', 'Skipped for calls with tools, AI Chat\'s among them.')}</span>}
                        </span>
                        <ActionButton size="xsmall" disabled={save.isPending || i === 0}
                          title={tr('admin.aiModels.fallbacks.up', 'Earlier')} aria-label={tr('admin.aiModels.fallbacks.up', 'Earlier')} onClick={() => change(cfg, moved(list, i, -1))} data-testid={`model-fallbacks-${cfg.id}-up-${id}`}>
                          <ArrowUp className="h-3.5 w-3.5" />
                        </ActionButton>
                        <ActionButton size="xsmall" disabled={save.isPending || i === list.length - 1}
                          title={tr('admin.aiModels.fallbacks.down', 'Later')} aria-label={tr('admin.aiModels.fallbacks.down', 'Later')} onClick={() => change(cfg, moved(list, i, 1))} data-testid={`model-fallbacks-${cfg.id}-down-${id}`}>
                          <ArrowDown className="h-3.5 w-3.5" />
                        </ActionButton>
                        <ActionButton size="xsmall" variant="criticalWeak" disabled={save.isPending}
                          title={tr('admin.aiModels.fallbacks.remove', 'Remove')} aria-label={tr('admin.aiModels.fallbacks.remove', 'Remove')} onClick={() => change(cfg, without(list, i))} data-testid={`model-fallbacks-${cfg.id}-remove-${id}`}>
                          <X className="h-3.5 w-3.5" />
                        </ActionButton>
                      </li>
                    )
                  })}
                </ol>
              )}
              {options.length > 0 && (
                <div className="mt-2 max-w-sm">
                  <Select
                    label={tr('admin.aiModels.fallbacks.add', 'Add a next model')}
                    options={options.map((c) => ({ value: String(c.id), label: c.name, listHint: getModelLabel(c.provider, c.model), testId: `model-fallbacks-${cfg.id}-add-${c.id}` }))}
                    value=""
                    onChange={(value) => void add(cfg, value)}
                    placeholder={tr('admin.aiModels.fallbacks.choose', 'Choose a model')}
                    disabled={save.isPending}
                    wrap
                    testId={`model-fallbacks-${cfg.id}-select`}
                  />
                </div>
              )}
              {save.variables?.id === cfg.id && <ActionFailure error={save.error} action="change" testId={`model-fallbacks-${cfg.id}-error`} className="mt-1" />}
            </div>
          )
        })}
      </div>
    </Card>
  )
}
