import { useTranslation } from 'react-i18next'
import { Bot, Plus } from '@/components/ui/icons'
import { useModelForm } from './admin-ai-models/useModelForm'
import ModelConfigForm from './admin-ai-models/ModelConfigForm'
import ModelConfigCard from './admin-ai-models/ModelConfigCard'
import ModelUses from './admin-ai-models/ModelUses'
import ModelFallbacks from './admin-ai-models/ModelFallbacks'
import { ActionFailure } from '@/components/ActionFailure'
import { SaveFailure } from '@/components/SaveFailure'
import { failureText } from '@/utils/failureText'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ResultSection } from '@/components/ui/ResultSection'
import { useProviderAvailability } from '@/hooks/useProviderAvailability'

export default function AdminAIModels() {
  const { t } = useTranslation()
  const tr = (key: string, fb: string) => t(key, { defaultValue: fb })
  const form = useModelForm()
  const unavailableReason = useProviderAvailability()[form.formProvider] ?? null
  const {
    configs,
    isLoading,
    configsError,
    refetchConfigs,
    editingId,
    isCreating,
    deleteMutation,
    activateMutation,
    resetForm,
    openEditForm,
    openCreateForm,
  } = form

  return (
    // page-scrolls: with a model's edit form open the page is longer than the screen, and its Update ends the page
    <PageShell className="page-scrolls min-w-0 gap-6 pb-20">
      {/* header */}
      <PageHead
        className="items-center"
        title={
          <span className="flex items-center gap-2">
            <Bot className="h-5 w-5 text-fg-neutral-muted" />
            {tr('admin.aiModels.title', 'AI Models')}
          </span>
        }
        description={tr('admin.aiModels.subtitle', 'Manage model connection settings used by the AI service.')}
        actions={!isCreating && editingId === null && (
          <ActionButton variant="brandSolid" onClick={openCreateForm} prefixIcon={<Plus className="h-4 w-4" />}>
            {tr('admin.aiModels.add', 'Add model')}
          </ActionButton>
        )}
      />

      {/* ── Create window ── */}
      {isCreating && (
        <Dialog
          size="md"
          body="scroll"
          title={tr('admin.aiModels.new', 'New model')}
          onClose={resetForm}
          busy={form.isSaving}
          testId="ai-model-create-dialog"
          footerStart={form.saveError ? <SaveFailure text={t('common.failed.save', { defaultValue: 'Not saved: {{reason}}', reason: failureText(form.saveError) })} testId="ai-model-save-error" /> : undefined}
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={resetForm} disabled={form.isSaving}>
                {tr('common.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton size="small" variant="brandSolid" loading={form.isSaving} onClick={form.handleSubmit} disabled={form.isSaving || !form.formName || !form.formModel || !!unavailableReason || !!form.baseUrlProblem || form.keyEnvMissing || form.keyEnvRefused || form.headersProblem}
                title={unavailableReason ?? undefined}>
                {tr('admin.aiModels.create', 'Create')}
              </ActionButton>
            </>
          }
        >
          <ModelConfigForm form={form} inModal />
        </Dialog>
      )}

      {/* ── which model answers which use ── */}
      {!!configs?.length && <ModelUses configs={configs} />}

      {/* ── what a model hands a refused call to ── */}
      {!!configs?.length && <ModelFallbacks configs={configs} />}

      {/* ── model config list ── */}
      {isLoading ? (
        <LoadingSection />
      ) : configsError && !configs ? (
        // not read is not "none registered"
        <ResultSection tone="critical" title={t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(configsError) })} action={<ActionButton size="small" onClick={() => void refetchConfigs()}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>} data-testid="ai-model-list-failed" />
      ) : !configs?.length && !isCreating ? (
        <ResultSection title={tr('admin.aiModels.empty', "No models registered. Add a model to answer with it. Until then, the AI uses the chart's ai.* values if they name a key or an address.")} />
      ) : (
        // configs an admin adds one at a time: no pager (the list guard skips it)
        <div className="min-w-0 space-y-3" data-list-bounded="model configs made by hand" data-testid="ai-model-list">
          {configs?.map((cfg) => {
            const isEditing = editingId === cfg.id
            return (
              <div key={cfg.id}>
                <ModelConfigCard
                  cfg={cfg}
                  isEditing={isEditing}
                  onEdit={openEditForm}
                  onCancelEdit={resetForm}
                  onDelete={deleteMutation.mutate}
                  deleting={deleteMutation.isPending && deleteMutation.variables === cfg.id}
                  activateMutation={activateMutation}
                />
                {deleteMutation.variables === cfg.id && <ActionFailure error={deleteMutation.error} action="delete" testId={`ai-model-delete-error-${cfg.id}`} className="mt-1 px-1" />}
                {activateMutation.variables === cfg.id && <ActionFailure error={activateMutation.error} action="change" testId={`ai-model-activate-error-${cfg.id}`} className="mt-1 px-1" />}
                {isEditing && <ModelConfigForm form={form} />}
              </div>
            )
          })}
        </div>
      )}
    </PageShell>
  )
}
