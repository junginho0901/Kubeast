import { useTranslation } from 'react-i18next'
import CustomDropdown from '@/components/CustomDropdown'
import ClaudeSubscriptionNotice from '@/components/ClaudeSubscriptionNotice'
import { ActionFailure } from '@/components/ActionFailure'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import {
  Check,
  AlertCircle,
  Loader2,
  Plus,
  Pencil,
  Zap,
  X,
  CircleDot,
} from 'lucide-react'
import { useProviderAvailability } from '@/hooks/useProviderAvailability'
import { keyVariablePlaceholder } from '@/constants/modelCatalog'
import { listDefault, providerOptions } from './helpers'
import type { ModelFormState } from './useModelForm'
import { NAME_MAX } from '@/utils/nameLimits'

interface Props {
  form: ModelFormState
  // inside the create window: no card, title or Cancel/Create row (the window has them)
  inModal?: boolean
}

export default function ModelConfigForm({ form, inModal }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fb: string) => t(key, { defaultValue: fb })
  const {
    editingId,
    formName, setFormName,
    formProvider,
    formModel, setFormModel,
    formCustomModel, setFormCustomModel,
    formBaseUrl, setFormBaseUrl, baseUrlProblem,
    formApiKeyEnv, setFormApiKeyEnv, keyEnvMissing, keyEnvRefused,
    formEnabled, setFormEnabled,
    formIsDefault, setFormIsDefault,
    formTier, setFormTier,
    formCaCert, setFormCaCert,
    formOptions, setFormOptions,
    formOptionsError,
    formMaxTokens, setFormMaxTokens,
    formToolResultChars, setFormToolResultChars,
    formContextTokens, setFormContextTokens, formContextError,
    formLimitsError,
    testing,
    testResult,
    currentProviderDef,
    currentModelOptions,
    modelList,
    isSaving,
    saveError,
    resetForm,
    handleProviderChange,
    handleSubmit,
    handleTest,
  } = form
  const unavailable = useProviderAvailability()
  const unavailableReason = unavailable[formProvider] ?? null
  const providerChoices = providerOptions(tr).map((o) =>
    unavailable[o.value] ? { ...o, muted: true, hint: tr('admin.aiModels.providerNotSetUp', 'Not set up') } : o)

  return (
    <div className={inModal ? 'space-y-4' : 'rounded-xl border border-hairline bg-slate-800 p-5 space-y-4 mt-2'}>
      {!inModal && <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
          {editingId ? (
            <>
              <Pencil className="h-3.5 w-3.5 text-slate-400" />
              {tr('admin.aiModels.edit', 'Edit model')}
            </>
          ) : (
            <>
              <Plus className="h-3.5 w-3.5 text-slate-400" />
              {tr('admin.aiModels.new', 'New model')}
            </>
          )}
        </h2>
        <button onClick={resetForm} className="text-slate-500 hover:text-slate-300 transition hit-area-40" aria-label={tr('common.close', 'Close')}>
          <X className="h-4 w-4" />
        </button>
      </div>}

      <div className="grid gap-4 md:grid-cols-2">
        {/* Name */}
        <div>
          <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('admin.aiModels.name', 'Name')}</label>
          <input
            type="text"
            value={formName}
            maxLength={NAME_MAX}
            onChange={(e) => setFormName(e.target.value)}
            placeholder={tr('admin.aiModels.namePlaceholder', 'e.g. my-gpt4')}
            className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
          />
        </div>

        {/* Provider — custom dropdown */}
        <CustomDropdown
          label={tr('admin.aiModels.provider', 'Provider')}
          options={providerChoices}
          value={formProvider}
          onChange={handleProviderChange}
          placeholder={tr('admin.aiModels.selectProvider', 'Select provider')}
          testId="provider-select"
        />

        {/* Model — 2-tier: dropdown + custom toggle */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-semibold text-slate-400">{tr('admin.aiModels.model', 'Model')}</label>
            {currentModelOptions.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFormCustomModel(!formCustomModel)
                  if (formCustomModel && currentModelOptions.length > 0) {
                    setFormModel(listDefault(formProvider, currentModelOptions.map((o) => o.value)))
                  }
                }}
                className="text-xs text-slate-400 hover:text-primary-400 transition"
              >
                {formCustomModel ? tr('admin.aiModels.selectFromList', '← Select from list') : tr('admin.aiModels.customModel', 'Custom model name →')}
              </button>
            )}
          </div>
          {!formCustomModel && currentModelOptions.length > 0 ? (
            <>
              <CustomDropdown
                options={currentModelOptions}
                value={formModel}
                onChange={setFormModel}
                placeholder={tr('admin.aiModels.selectModel', 'Select model')}
                testId="model-select"
              />
              <p className="mt-1 text-xs text-slate-500" data-testid="model-list-source" title={modelList.error}>
                {modelList.noList
                  ? tr('admin.aiModels.modelsNoList', 'Built-in list — Claude Code has no model list.')
                  : modelList.loading
                  ? tr('admin.aiModels.modelsLoading', 'Loading the provider\'s model list…')
                  : modelList.fromProvider
                    ? t('admin.aiModels.modelsFromProvider', { count: modelList.count, defaultValue: 'From the provider ({{count}})' })
                    : modelList.error
                    ? t('admin.aiModels.modelsBuiltInWhy', { reason: modelList.error, defaultValue: 'Built-in list — the provider\'s list could not be read: {{reason}}' })
                    : tr('admin.aiModels.modelsBuiltIn', 'Built-in list — the provider\'s list could not be read.')}
              </p>
            </>
          ) : (
            <input
              type="text"
              value={formModel}
              onChange={(e) => setFormModel(e.target.value)}
              placeholder={currentProviderDef.modelPlaceholder ?? tr('admin.aiModels.modelPlaceholder', 'e.g. gpt-6-luna')}
              data-testid="model-input"
              className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
            />
          )}
          {/* typed by hand, or a list with no candidates: why the provider's list is not here still shows */}
          {(formCustomModel || currentModelOptions.length === 0) && !modelList.noList && !modelList.loading && modelList.error && (
            <p className="mt-1 text-[10px] text-slate-500 break-words" data-testid="model-list-failed" title={modelList.error}>
              {t('admin.aiModels.modelsListFailed', { reason: modelList.error, defaultValue: "The provider's model list could not be read: {{reason}}" })}
            </p>
          )}
          {currentProviderDef.modelHintKey && (
            <p className="mt-1 text-xs text-slate-500" data-testid="model-hint">{t(currentProviderDef.modelHintKey)}</p>
          )}
        </div>

        {/* Base URL */}
        {currentProviderDef.needsBaseUrl && (
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Base URL {currentProviderDef.id !== 'custom' ? tr('admin.aiModels.required', '(required)') : ''}
            </label>
            <input
              type="text"
              value={formBaseUrl}
              onChange={(e) => setFormBaseUrl(e.target.value)}
              placeholder={currentProviderDef.baseUrlPlaceholder || 'https://api.example.com/v1'}
              data-testid="model-base-url"
              className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
            />
            <UrlFieldProblem problem={baseUrlProblem} testId="model-base-url-problem" />
            {currentProviderDef.baseUrlHintKey && (
              <p className="mt-1 text-xs text-slate-500" data-testid="base-url-hint">{t(currentProviderDef.baseUrlHintKey)}</p>
            )}
          </div>
        )}

        {/* API key env var — the key itself is never stored */}
        {currentProviderDef.needsApiKey !== false && (
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('admin.aiModels.apiKeyEnv', 'API key env var')}</label>
            <input
              type="text"
              value={formApiKeyEnv}
              onChange={(e) => setFormApiKeyEnv(e.target.value)}
              placeholder={keyVariablePlaceholder(currentProviderDef)}
              spellCheck={false}
              data-testid="model-key-env"
              className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 font-mono text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
            />
            {keyEnvMissing && (
              <p role="alert" data-testid="model-key-env-missing" className="mt-1 text-xs text-notice-text-failed">
                {tr('admin.aiModels.apiKeyEnvMissing', 'Enter the name of the env var that holds the API key')}
              </p>
            )}
            {keyEnvRefused && (
              <p role="alert" data-testid="model-key-env-refused" className="mt-1 text-xs text-notice-text-failed">
                {tr('admin.aiModels.apiKeyEnvRefused', 'Enter the name of the variable, not the key itself. The name is OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY or CLAUDE_CODE_OAUTH_TOKEN, or starts with KUBEAST_AI_KEY_ (capital letters, digits and _).')}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-500">
              {tr('admin.aiModels.apiKeyEnvHint', 'Name of the environment variable in ai-service that holds the key (Helm values ai.*ApiKey or ai.apiKeysSecret). Keys are never stored in the database.')}
            </p>
          </div>
        )}
      </div>

      {currentProviderDef.id === 'claude-code' && <ClaudeSubscriptionNotice unavailableReason={unavailableReason} />}

      {/* tool calling warning */}
      {(() => {
        const md = currentProviderDef.models.find((m) => m.name === formModel)
        if (md && !md.functionCalling) {
          return (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300 flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {tr('admin.aiModels.noToolCalling', 'This model does not support tool/function calling. AI assistant features that require tools will not work.')}
            </div>
          )
        }
        return null
      })()}

      {/* Limits — every provider (options.max_tokens, options.tool_result_chars) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="model-limits">
        <div>
          <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('admin.aiModels.maxTokens', 'Answer length (tokens)')}</label>
          <input
            type="text"
            inputMode="numeric"
            value={formMaxTokens}
            onChange={(e) => setFormMaxTokens(e.target.value)}
            placeholder={formProvider === 'claude-code' ? '' : '4096'}
            data-testid="max-tokens-input"
            className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400 disabled:opacity-50"
          />
          <p className="mt-1 text-xs text-slate-500">
            {formProvider === 'claude-code'
              ? tr('admin.aiModels.maxTokensSubscription', "Empty: Claude Code's own length for the model. A number is each Claude Code run's output limit, lowered to the model's own cap.")
              : tr('admin.aiModels.maxTokensHint', 'Empty: 4,096 for chat answers, 2,048 for each alert investigation step. A reasoning model counts its reasoning in it.')}
          </p>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('admin.aiModels.toolResultChars', 'Tool result length (characters)')}</label>
          <input
            type="text"
            inputMode="numeric"
            value={formToolResultChars}
            onChange={(e) => setFormToolResultChars(e.target.value)}
            placeholder="6000"
            data-testid="tool-result-chars-input"
            className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
          />
          <p className="mt-1 text-xs text-slate-500">
            {tr('admin.aiModels.toolResultCharsHint', 'Empty: 6,000. A longer tool result is cut to this before the model reads it (1,000 to 200,000).')}
          </p>
        </div>
        {formLimitsError && (
          <p className="text-xs text-red-400 flex items-center gap-1 sm:col-span-2" data-testid="limits-error">
            <AlertCircle className="h-3 w-3" /> {tr(`admin.aiModels.limitsError.${formLimitsError}`, formLimitsError)}
          </p>
        )}
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('admin.aiModels.contextTokens', 'Context window (tokens)')}</label>
        <input
          type="text"
          inputMode="numeric"
          value={formContextTokens}
          onChange={(e) => setFormContextTokens(e.target.value)}
          data-testid="context-tokens-input"
          className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
        />
        <p className="mt-1 text-xs text-slate-500">
          {tr('admin.aiModels.contextTokensHint', "Empty: not set. The size of this model's context window, which an answer's context share is measured against; nothing is sent to the model with it (1 to 100,000,000).")}
        </p>
        {formContextError && (
          <p className="mt-1 text-xs text-red-400 flex items-center gap-1" data-testid="context-tokens-error">
            <AlertCircle className="h-3 w-3" /> {tr('admin.aiModels.contextTokensError', 'The context window is a whole number from 1 to 100,000,000.')}
          </p>
        )}
      </div>

      {/* Advanced — local / self-hosted models (options + CA cert) */}
      {(currentProviderDef.needsApiKey === false ||
        currentProviderDef.id === 'custom' ||
        currentProviderDef.needsBaseUrl) && (
        <details className="border-t border-hairline pt-3" open={!!(formOptions || formCaCert)}>
          <summary className="cursor-pointer text-xs font-semibold text-slate-400 select-none">
            {tr('admin.aiModels.advanced', 'Advanced (local / self-hosted)')}
          </summary>
          <div className="mt-3 space-y-3">
            {/* Generation options (JSON) */}
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">
                {tr('admin.aiModels.options', 'Generation options (JSON)')}
              </label>
              <textarea
                value={formOptions}
                onChange={(e) => setFormOptions(e.target.value)}
                rows={4}
                spellCheck={false}
                placeholder={'{\n  "temperature": 0.7,\n  "top_p": 0.9,\n  "num_ctx": 8192\n}'}
                className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
              />
              <p className="mt-1 text-xs text-slate-500">
                {tr('admin.aiModels.optionsHint',
                  'Standard params (temperature, top_p, seed, max_tokens) are sent to all providers. Provider-specific keys (e.g. num_ctx) are best-effort and may be ignored over OpenAI-compatible endpoints.')}
              </p>
              {formOptionsError && (
                <p className="mt-1 text-xs text-red-400 flex items-center gap-1">
                  <AlertCircle className="h-3 w-3" /> {formOptionsError}
                </p>
              )}
            </div>
            {/* CA certificate (PEM) */}
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">
                {tr('admin.aiModels.caCert', 'CA certificate (PEM)')}
              </label>
              <textarea
                value={formCaCert}
                onChange={(e) => setFormCaCert(e.target.value)}
                rows={3}
                spellCheck={false}
                placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
              />
              <p className="mt-1 text-xs text-slate-500">
                {tr('admin.aiModels.caCertHint',
                  'Trust a self-signed CA for HTTPS self-hosted endpoints. Leave empty to use system CAs.')}
              </p>
            </div>
          </div>
        </details>
      )}

      <CustomDropdown
        label={tr('admin.aiModels.tier', 'Tier')}
        options={[
          { value: 'default', label: tr('admin.aiModels.tierDefault', 'Default'), hint: tr('admin.aiModels.tierDefaultHint', 'the chat'), testId: 'tier-option-default' },
          { value: 'economy', label: tr('admin.aiModels.tierEconomy', 'Economy'), hint: tr('admin.aiModels.tierEconomyHint', 'history summaries and the floating assistant'), testId: 'tier-option-economy' },
        ]}
        value={formTier}
        onChange={(v) => setFormTier(v === 'economy' ? 'economy' : 'default')}
        testId="tier-select"
      />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
        <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={formEnabled}
            onChange={(e) => setFormEnabled(e.target.checked)}
            className="rounded-sm border-slate-600"
          />
          {tr('admin.aiModels.enabled', 'Enabled')}
        </label>
        <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={formIsDefault}
            onChange={(e) => setFormIsDefault(e.target.checked)}
            className="rounded-sm border-slate-600"
          />
          <CircleDot className="h-3.5 w-3.5 text-emerald-400" />
          {tr('admin.aiModels.setActive', 'Set as active')}
        </label>
      </div>

      {/* actions row */}
      <div className="flex flex-wrap items-center gap-3 pt-2">
        <button
          onClick={handleTest}
          disabled={testing || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
          title={unavailableReason ?? undefined}
          className="btn-row inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
        >
          {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-slate-400" />}
          {tr('admin.aiModels.test', 'Test')}
        </button>

        {testResult && (
          <span className={`text-xs font-medium ${testResult.success ? 'text-emerald-400' : 'text-red-400'}`}>
            {testResult.success ? <Check className="inline h-3.5 w-3.5" /> : <AlertCircle className="inline h-3.5 w-3.5" />}
            {' '}{testResult.message}
          </span>
        )}

        {!inModal && <div className="ml-auto flex gap-2">
          <button
            onClick={resetForm}
            className="btn btn-secondary px-3 py-1.5 text-xs"
          >
            {tr('common.cancel', 'Cancel')}
          </button>
          <button
            onClick={handleSubmit}
            disabled={isSaving || !formName || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
            title={unavailableReason ?? undefined}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {editingId ? tr('admin.aiModels.update', 'Update') : tr('admin.aiModels.create', 'Create')}
          </button>
        </div>}
      </div>

      {!inModal && <ActionFailure error={saveError} action="save" testId="ai-model-save-error" />}

      {/* A new key in the Secret reaches ai-service only after a restart — only for a new model */}
      {!editingId && testResult && !testResult.success && (
        <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-300/80 space-y-2">
          <p className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {tr('admin.aiModels.testFailedHint', "Connection test failed. If you've recently added a new API key to the Kubernetes Secret, the ai-service pod may need a restart to pick up the new environment variable.")}
          </p>
          <code className="block font-mono text-[11px] text-amber-200" data-testid="ai-key-restart-command">
            kubectl -n &lt;namespace&gt; rollout restart deployment/ai-service
          </code>
        </div>
      )}
    </div>
  )
}
