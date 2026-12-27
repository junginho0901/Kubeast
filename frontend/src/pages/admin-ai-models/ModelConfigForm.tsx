import type { ElementType } from 'react'
import { useTranslation } from 'react-i18next'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { Field } from '@/components/ui/Field'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import Select from '@/components/ui/Select'
import { Textarea, TextField } from '@/components/ui/TextField'
import ClaudeSubscriptionNotice from '@/components/ClaudeSubscriptionNotice'
import { ActionFailure } from '@/components/ActionFailure'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import {
  Check,
  AlertCircle,
  Plus,
  Pencil,
  Zap,
  X,
  CircleDot,
} from '@/components/ui/icons'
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
    storedHeaders, headersMoved, headersProblem, formHeaders, setFormHeaders,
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
  const Frame: ElementType = inModal ? 'div' : Card

  return (
    <Frame className={inModal ? 'space-y-4' : 'space-y-4 mt-2'}>
      {!inModal && <div className="flex items-center justify-between">
        <h2 className="text-subsection-title text-fg-neutral flex items-center gap-2">
          {editingId ? (
            <>
              <Pencil className="h-3.5 w-3.5 text-fg-neutral-muted" />
              {tr('admin.aiModels.edit', 'Edit model')}
            </>
          ) : (
            <>
              <Plus className="h-3.5 w-3.5 text-fg-neutral-muted" />
              {tr('admin.aiModels.new', 'New model')}
            </>
          )}
        </h2>
        <IconButton hitArea onClick={resetForm} aria-label={tr('common.close', 'Close')} icon={<X className="h-4 w-4" />} />
      </div>}

      <div className="grid gap-4 md:grid-cols-2">
        {/* Name */}
        <Field label={tr('admin.aiModels.name', 'Name')}>
          {(ids) => (
            <TextField
              {...ids}
              value={formName}
              maxLength={NAME_MAX}
              onChange={(e) => setFormName(e.target.value)}
              placeholder={tr('admin.aiModels.namePlaceholder', 'e.g. my-gpt4')}
              className="w-full"
            />
          )}
        </Field>

        {/* Provider — custom dropdown */}
        <Select
          label={tr('admin.aiModels.provider', 'Provider')}
          options={providerChoices}
          value={formProvider}
          onChange={handleProviderChange}
          placeholder={tr('admin.aiModels.selectProvider', 'Select provider')}
          testId="provider-select"
        />

        {/* Model — 2-tier: dropdown + custom toggle */}
        <div className="relative">
          {currentModelOptions.length > 0 && (
            <LinkButton
              tone="neutral"
              size="xs"
              className="absolute right-0 top-0 min-h-6"
              onClick={() => {
                setFormCustomModel(!formCustomModel)
                if (formCustomModel && currentModelOptions.length > 0) {
                  setFormModel(listDefault(formProvider, currentModelOptions.map((o) => o.value)))
                }
              }}
            >
              {formCustomModel ? tr('admin.aiModels.selectFromList', '← Select from list') : tr('admin.aiModels.customModel', 'Custom model name →')}
            </LinkButton>
          )}
          <Field label={tr('admin.aiModels.model', 'Model')}>
            {(ids) => (
              <>
                {!formCustomModel && currentModelOptions.length > 0 ? (
                  <>
                    <Select
                      id={ids.id}
                      options={currentModelOptions}
                      value={formModel}
                      onChange={setFormModel}
                      placeholder={tr('admin.aiModels.selectModel', 'Select model')}
                      testId="model-select"
                    />
                    <p className="text-xs text-fg-neutral-subtle" data-testid="model-list-source" title={modelList.error}>
                      {modelList.noList
                        ? tr('admin.aiModels.modelsNoList', 'Built-in list: Claude Code has no model list.')
                        : modelList.loading
                        ? tr('admin.aiModels.modelsLoading', 'Loading the provider\'s model list…')
                        : modelList.fromProvider
                          ? t('admin.aiModels.modelsFromProvider', { count: modelList.count, defaultValue: 'From the provider ({{count}})' })
                          : modelList.error
                          ? t('admin.aiModels.modelsBuiltInWhy', { reason: modelList.error, defaultValue: 'Built-in list: the provider\'s list could not be read: {{reason}}' })
                          : tr('admin.aiModels.modelsBuiltIn', 'Built-in list: the provider\'s list could not be read.')}
                    </p>
                  </>
                ) : (
                  <TextField
                    {...ids}
                    value={formModel}
                    onChange={(e) => setFormModel(e.target.value)}
                    placeholder={currentProviderDef.modelPlaceholder ?? tr('admin.aiModels.modelPlaceholder', 'e.g. gpt-6-luna')}
                    data-testid="model-input"
                    className="w-full"
                  />
                )}
                {/* typed by hand, or a list with no candidates: why the provider's list is not here still shows */}
                {(formCustomModel || currentModelOptions.length === 0) && !modelList.noList && !modelList.loading && modelList.error && (
                  <p className="text-t1 text-fg-neutral-subtle break-words" data-testid="model-list-failed" title={modelList.error}>
                    {t('admin.aiModels.modelsListFailed', { reason: modelList.error, defaultValue: "The provider's model list could not be read: {{reason}}" })}
                  </p>
                )}
                {currentProviderDef.modelHintKey && (
                  <p className="text-xs text-fg-neutral-subtle" data-testid="model-hint">{t(currentProviderDef.modelHintKey)}</p>
                )}
              </>
            )}
          </Field>
        </div>

        {/* Base URL */}
        {currentProviderDef.needsBaseUrl && (
          <Field label={<>Base URL {currentProviderDef.id !== 'custom' ? tr('admin.aiModels.required', '(required)') : ''}</>}>
            {(ids) => (
              <>
                <TextField
                  {...ids}
                  value={formBaseUrl}
                  invalid={!!baseUrlProblem}
                  onChange={(e) => setFormBaseUrl(e.target.value)}
                  placeholder={currentProviderDef.baseUrlPlaceholder || 'https://api.example.com/v1'}
                  data-testid="model-base-url"
                  className="w-full"
                />
                <UrlFieldProblem problem={baseUrlProblem} testId="model-base-url-problem" />
                {currentProviderDef.baseUrlHintKey && (
                  <p className="text-xs text-fg-neutral-subtle" data-testid="base-url-hint">{t(currentProviderDef.baseUrlHintKey)}</p>
                )}
              </>
            )}
          </Field>
        )}

        {/* API key env var — the key itself is never stored */}
        {currentProviderDef.needsApiKey !== false && (
          <Field
            label={tr('admin.aiModels.apiKeyEnv', 'API key env var')}
            hint={tr('admin.aiModels.apiKeyEnvHint', 'Name of the environment variable in ai-service that holds the key (Helm values ai.*ApiKey or ai.apiKeysSecret). Keys are never stored in the database.')}
          >
            {(ids) => (
              <>
                <TextField
                  {...ids}
                  mono
                  value={formApiKeyEnv}
                  invalid={keyEnvMissing || keyEnvRefused}
                  onChange={(e) => setFormApiKeyEnv(e.target.value)}
                  placeholder={keyVariablePlaceholder(currentProviderDef)}
                  spellCheck={false}
                  data-testid="model-key-env"
                  className="w-full"
                />
                {keyEnvMissing && (
                  <p role="alert" data-testid="model-key-env-missing" className="text-xs text-fg-critical">
                    {tr('admin.aiModels.apiKeyEnvMissing', 'Enter the name of the env var that holds the API key')}
                  </p>
                )}
                {keyEnvRefused && (
                  <p role="alert" data-testid="model-key-env-refused" className="text-xs text-fg-critical">
                    {tr('admin.aiModels.apiKeyEnvRefused', 'Enter the name of the variable, not the key itself. The name is OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY or CLAUDE_CODE_OAUTH_TOKEN, or starts with KUBEAST_AI_KEY_ (capital letters, digits and _).')}
                  </p>
                )}
              </>
            )}
          </Field>
        )}
      </div>

      {currentProviderDef.id === 'claude-code' && <ClaudeSubscriptionNotice unavailableReason={unavailableReason} />}

      {/* tool calling warning */}
      {(() => {
        const md = currentProviderDef.models.find((m) => m.name === formModel)
        if (md && !md.functionCalling) {
          return (
            <Callout tone="warning" className="text-xs" icon={<AlertCircle />}>
              {tr('admin.aiModels.noToolCalling', 'This model does not support tool/function calling. AI assistant features that require tools will not work.')}
            </Callout>
          )
        }
        return null
      })()}

      {/* Limits — every provider (options.max_tokens, options.tool_result_chars) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="model-limits">
        <Field
          label={tr('admin.aiModels.maxTokens', 'Answer length (tokens)')}
          hint={formProvider === 'claude-code'
            ? tr('admin.aiModels.maxTokensSubscription', "Empty: Claude Code's own length for the model. A number is each Claude Code run's output limit, lowered to the model's own cap.")
            : tr('admin.aiModels.maxTokensHint', 'Empty: 4,096 for chat answers, 2,048 for each alert investigation step. A reasoning model counts its reasoning in it.')}
        >
          {(ids) => (
            <TextField
              {...ids}
              inputMode="numeric"
              value={formMaxTokens}
              onChange={(e) => setFormMaxTokens(e.target.value)}
              placeholder={formProvider === 'claude-code' ? '' : '4096'}
              data-testid="max-tokens-input"
              className="w-full"
            />
          )}
        </Field>
        <Field
          label={tr('admin.aiModels.toolResultChars', 'Tool result length (characters)')}
          hint={tr('admin.aiModels.toolResultCharsHint', 'Empty: 6,000. A longer tool result is cut to this before the model reads it (1,000 to 200,000).')}
        >
          {(ids) => (
            <TextField
              {...ids}
              inputMode="numeric"
              value={formToolResultChars}
              onChange={(e) => setFormToolResultChars(e.target.value)}
              placeholder="6000"
              data-testid="tool-result-chars-input"
              className="w-full"
            />
          )}
        </Field>
        {formLimitsError && (
          <p className="text-xs text-fg-critical flex items-center gap-1 sm:col-span-2" data-testid="limits-error">
            <AlertCircle className="h-3 w-3" /> {tr(`admin.aiModels.limitsError.${formLimitsError}`, formLimitsError)}
          </p>
        )}
      </div>

      <Field
        label={tr('admin.aiModels.contextTokens', 'Context window (tokens)')}
        hint={tr('admin.aiModels.contextTokensHint', "Empty: not set. The size of this model's context window, which an answer's context share is measured against; nothing is sent to the model with it (1 to 100,000,000).")}
      >
        {(ids) => (
          <>
            <TextField
              {...ids}
              inputMode="numeric"
              value={formContextTokens}
              invalid={!!formContextError}
              onChange={(e) => setFormContextTokens(e.target.value)}
              data-testid="context-tokens-input"
              className="w-full"
            />
            {formContextError && (
              <p className="text-xs text-fg-critical flex items-center gap-1" data-testid="context-tokens-error">
                <AlertCircle className="h-3 w-3" /> {tr('admin.aiModels.contextTokensError', 'The context window is a whole number from 1 to 100,000,000.')}
              </p>
            )}
          </>
        )}
      </Field>

      {headersMoved && (
        <Field
          label={tr('admin.aiModels.movedHeaders', 'Extra headers (JSON)')}
          hint={t('admin.aiModels.movedHeadersHint', {
            names: storedHeaders.join(', '),
            defaultValue: 'The stored headers ({{names}}) were given for the old provider or address. Enter them again with their values, or {} to remove them.',
          })}
        >
          {(ids) => (
            <Textarea
              {...ids}
              mono
              value={formHeaders}
              invalid={headersProblem && formHeaders.trim() !== ''}
              onChange={(e) => setFormHeaders(e.target.value)}
              rows={3}
              spellCheck={false}
              data-testid="model-moved-headers"
              className="w-full"
            />
          )}
        </Field>
      )}

      {/* Advanced — local / self-hosted models (options + CA cert) */}
      {(currentProviderDef.needsApiKey === false ||
        currentProviderDef.id === 'custom' ||
        currentProviderDef.needsBaseUrl) && (
        <Accordion
          key={editingId ?? 'new'}
          defaultOpen={!!(formOptions || formCaCert)}
          title={tr('admin.aiModels.advanced', 'Advanced (local / self-hosted)')}
        >
          <div className="space-y-3">
            {/* Generation options (JSON) */}
            <Field
              label={tr('admin.aiModels.options', 'Generation options (JSON)')}
              hint={tr('admin.aiModels.optionsHint',
                'Standard params (temperature, top_p, seed, max_tokens) are sent to all providers. Provider-specific keys (e.g. num_ctx) are best-effort and may be ignored over OpenAI-compatible endpoints.')}
            >
              {(ids) => (
                <>
                  <Textarea
                    {...ids}
                    mono
                    value={formOptions}
                    invalid={!!formOptionsError}
                    onChange={(e) => setFormOptions(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    placeholder={'{\n  "temperature": 0.7,\n  "top_p": 0.9,\n  "num_ctx": 8192\n}'}
                    className="w-full"
                  />
                  {formOptionsError && (
                    <p className="text-xs text-fg-critical flex items-center gap-1">
                      <AlertCircle className="h-3 w-3" /> {formOptionsError}
                    </p>
                  )}
                </>
              )}
            </Field>
            {/* CA certificate (PEM) */}
            <Field
              label={tr('admin.aiModels.caCert', 'CA certificate (PEM)')}
              hint={tr('admin.aiModels.caCertHint',
                'Trust a self-signed CA for HTTPS self-hosted endpoints. Leave empty to use system CAs.')}
            >
              {(ids) => (
                <Textarea
                  {...ids}
                  mono
                  value={formCaCert}
                  onChange={(e) => setFormCaCert(e.target.value)}
                  rows={3}
                  spellCheck={false}
                  placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                  className="w-full"
                />
              )}
            </Field>
          </div>
        </Accordion>
      )}

      <Select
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
        <Checkbox checked={formEnabled} onCheckedChange={setFormEnabled} label={tr('admin.aiModels.enabled', 'Enabled')} />
        <Checkbox
          checked={formIsDefault}
          onCheckedChange={setFormIsDefault}
          label={<span className="inline-flex items-center gap-1.5"><CircleDot className="h-3.5 w-3.5 text-fg-positive" />{tr('admin.aiModels.setActive', 'Set as active')}</span>}
        />
      </div>

      {/* actions row */}
      <div className="flex flex-wrap items-center gap-3 pt-2">
        <ActionButton
          size="xsmall"
          onClick={handleTest}
          loading={testing}
          disabled={testing || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
          title={unavailableReason ?? undefined}
          prefixIcon={<Zap className="h-3.5 w-3.5 text-fg-neutral-muted" />}
        >
          {tr('admin.aiModels.test', 'Test')}
        </ActionButton>

        {testResult && (
          <span className={`text-xs font-medium ${testResult.success ? 'text-fg-positive' : 'text-fg-critical'}`}>
            {testResult.success ? <Check className="inline h-3.5 w-3.5" /> : <AlertCircle className="inline h-3.5 w-3.5" />}
            {' '}{testResult.message}
          </span>
        )}

        {!inModal && <div className="ml-auto flex gap-2">
          <ActionButton
            size="xsmall"
            onClick={resetForm}
          >
            {tr('common.cancel', 'Cancel')}
          </ActionButton>
          <ActionButton
            size="xsmall"
            variant="brandSolid"
            onClick={handleSubmit}
            loading={isSaving}
            disabled={isSaving || !formName || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused || headersProblem}
            title={unavailableReason ?? undefined}
          >
            {editingId ? tr('admin.aiModels.update', 'Update') : tr('admin.aiModels.create', 'Create')}
          </ActionButton>
        </div>}
      </div>

      {!inModal && <ActionFailure error={saveError} action="save" testId="ai-model-save-error" />}

      {/* A new key in the Secret reaches ai-service only after a restart — only for a new model */}
      {!editingId && testResult && !testResult.success && (
        <Callout tone="warning" className="text-xs">
          <p className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {tr('admin.aiModels.testFailedHint', "Connection test failed. If you've recently added a new API key to the Kubernetes Secret, the ai-service pod may need a restart to pick up the new environment variable.")}
          </p>
          <code className="mt-2 block font-mono text-t1 text-fg-warning-strong" data-testid="ai-key-restart-command">
            kubectl -n &lt;namespace&gt; rollout restart deployment/ai-service
          </code>
        </Callout>
      )}
    </Frame>
  )
}
