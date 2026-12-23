import { useTranslation } from 'react-i18next'
import { Bot, Loader2, Plus } from 'lucide-react'
import { useModelForm } from './admin-ai-models/useModelForm'
import ModelConfigForm from './admin-ai-models/ModelConfigForm'
import ModelConfigCard from './admin-ai-models/ModelConfigCard'
import ModelUses from './admin-ai-models/ModelUses'
import ModelFallbacks from './admin-ai-models/ModelFallbacks'
import { ActionFailure } from '@/components/ActionFailure'
import { SaveFailure } from '@/components/SaveFailure'
import { failureText } from '@/utils/failureText'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { useProviderAvailability } from '@/hooks/useProviderAvailability'

export default function AdminAIModels() {
  const { t } = useTranslation()
  const tr = (key: string, fb: string) => t(key, { defaultValue: fb })
  const form = useModelForm()
  const unavailableReason = useProviderAvailability()[form.formProvider] ?? null
  const {
    configs,
    isLoading,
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
    <div className="page-scrolls min-w-0 space-y-6">
      {/* header */}
      <div className="page-head items-center">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold text-ink flex items-center gap-2">
            <Bot className="h-5 w-5 text-slate-400" />
            {tr('admin.aiModels.title', 'AI model configuration')}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {tr('admin.aiModels.subtitle', 'Manage LLM provider configurations used by the AI assistant.')}
          </p>
        </div>
        {!isCreating && editingId === null && (
          <button
            onClick={openCreateForm}
            className="btn btn-primary flex items-center gap-2"
          >
            <Plus className="h-4 w-4" />
            {tr('admin.aiModels.add', 'Add model')}
          </button>
        )}
      </div>

      {/* ── Create window ── */}
      {isCreating && (
        <ModalFrame
          size="md"
          body="scroll"
          title={tr('admin.aiModels.new', 'New model')}
          onClose={resetForm}
          busy={form.isSaving}
          testId="ai-model-create-dialog"
          footerStart={form.saveError ? <SaveFailure text={t('common.failed.save', { defaultValue: 'Not saved: {{reason}}', reason: failureText(form.saveError) })} testId="ai-model-save-error" /> : undefined}
          footer={
            <>
              <button type="button" onClick={resetForm} className={modalButton.cancel} disabled={form.isSaving}>
                {tr('common.cancel', 'Cancel')}
              </button>
              <button type="button" onClick={form.handleSubmit} disabled={form.isSaving || !form.formName || !form.formModel || !!unavailableReason || !!form.baseUrlProblem || form.keyEnvMissing || form.keyEnvRefused}
                title={unavailableReason ?? undefined} className={modalButton.primary}>
                {form.isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                {tr('admin.aiModels.create', 'Create')}
              </button>
            </>
          }
        >
          <ModelConfigForm form={form} inModal />
        </ModalFrame>
      )}

      {/* ── which model answers which use ── */}
      {!!configs?.length && <ModelUses configs={configs} />}

      {/* ── what a model hands a refused call to ── */}
      {!!configs?.length && <ModelFallbacks configs={configs} />}

      {/* ── model config list ── */}
      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
        </div>
      ) : !configs?.length && !isCreating ? (
        <div className="text-center py-12 text-sm text-slate-500">
          {tr('admin.aiModels.empty', "No models registered. Until one is added, the AI runs on the chart's ai.* values if they name a key or an address, and otherwise says no model is set up.")}
        </div>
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
    </div>
  )
}
