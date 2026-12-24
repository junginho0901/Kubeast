import { useMemo, useState, type MutableRefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/services/api'
import { AlertCircle, Bot, Check, Loader2, Zap } from 'lucide-react'
import {
  PROVIDER_CATALOG,
  getDefaultModel,
  getProvider,
  keyVariableMissing,
  keyVariablePlaceholder,
  keyVariableRefused,
  modelNoteText,
  noToolsText,
  providerLabel,
  type ProviderDef,
} from '@/constants/modelCatalog'
import CustomDropdown, { type DropdownOption } from '@/components/CustomDropdown'
import ClaudeSubscriptionNotice from '@/components/ClaudeSubscriptionNotice'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { useProviderAvailability } from '@/hooks/useProviderAvailability'
import { urlProblem } from '@/utils/urlField'
import { failureText } from '@/utils/failureText'
import { useResultFor } from '@/hooks/useResultFor'

interface SetupAIModelPageProps {
  navigatingRef: MutableRefObject<boolean>
  tr: (key: string, fallback: string) => string
}

export default function SetupAIModelPage({ navigatingRef, tr }: SetupAIModelPageProps) {
  const navigate = useNavigate()

  const [selectedProvider, setSelectedProvider] = useState('openai')
  const [aiModel, setAiModel] = useState(() => getDefaultModel('openai'))
  const [aiCustomModel, setAiCustomModel] = useState(false) // true = free text input
  // Env var in ai-service that holds the provider key — the key itself is never stored
  const [aiApiKeyEnv, setAiApiKeyEnv] = useState(PROVIDER_CATALOG[0].defaultApiKeyEnv)
  const [aiBaseUrl, setAiBaseUrl] = useState('')
  const [aiTesting, setAiTesting] = useState(false)
  // the Test answer, of the values it tested (provider, model, base URL, key variable): an edit of any drops it
  const [aiTestResult, setAiTestResult] = useResultFor<{ success: boolean; message: string }>(
    [selectedProvider, aiModel, aiBaseUrl.trim(), aiApiKeyEnv.trim()],
  )
  const [aiSaving, setAiSaving] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  const handleProviderChange = (providerId: string) => {
    setSelectedProvider(providerId)
    const prov = getProvider(providerId)
    if (prov) {
      setAiModel(getDefaultModel(providerId))
      setAiCustomModel(false)
      setAiBaseUrl(prov.defaultBaseUrl ?? '')
      setAiApiKeyEnv(prov.defaultApiKeyEnv ?? '')
      setAiTestResult(null)
      setAiError(null)
    }
  }

  const currentProviderDef: ProviderDef = getProvider(selectedProvider) ?? PROVIDER_CATALOG[0]
  const unavailable = useProviderAvailability()
  const unavailableReason = unavailable[selectedProvider] ?? null
  const baseUrlProblem = currentProviderDef.needsBaseUrl ? urlProblem(aiBaseUrl) : null
  const keyEnvMissing = keyVariableMissing(currentProviderDef, aiApiKeyEnv)
  const keyEnvRefused = currentProviderDef.needsApiKey && keyVariableRefused(aiApiKeyEnv)

  const modelDropdownOptions: DropdownOption[] = useMemo(
    () =>
      currentProviderDef.models.map((m) => ({
        value: m.name,
        label: m.label ?? m.name,
        listHint: m.note && modelNoteText(m.note, tr),
        hint: !m.functionCalling ? noToolsText(tr) : undefined,
      })),
    [currentProviderDef, tr],
  )

  const handleTestConnection = async () => {
    setAiTesting(true)
    setAiTestResult(null)
    setAiError(null)
    try {
      const baseUrl = aiBaseUrl.trim() || undefined
      const result = await api.testModelConnection({
        provider: selectedProvider,
        model: aiModel,
        base_url: baseUrl,
        api_key_env: currentProviderDef.needsApiKey ? aiApiKeyEnv.trim() || undefined : undefined,
        tls_verify: true,
      })
      setAiTestResult(result)
    } catch (e: unknown) {
      setAiTestResult({ success: false, message: failureText(e) })
    } finally {
      setAiTesting(false)
    }
  }

  const handleSaveModel = async () => {
    setAiSaving(true)
    setAiError(null)
    try {
      await api.createModelConfig({
        name: `${selectedProvider}-setup`,
        provider: selectedProvider,
        model: aiModel,
        base_url: aiBaseUrl.trim() || undefined,
        api_key_env: currentProviderDef.needsApiKey ? aiApiKeyEnv.trim() || undefined : undefined,
        tls_verify: true,
        enabled: true,
        is_default: true,
      })

      navigatingRef.current = true
      setTimeout(() => {
        navigate('/', { replace: true })
      }, 400)
    } catch (e: unknown) {
      setAiError(failureText(e))
    } finally {
      setAiSaving(false)
    }
  }

  const handleSkipAi = () => {
    navigatingRef.current = true
    navigate('/', { replace: true })
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8">
      {/* header */}
      <div className="space-y-2">
        <div className="badge badge-neutral gap-2">
          <Bot className="h-3.5 w-3.5 text-primary-400" />
          {tr('setup.ai.badge', 'AI configuration')}
        </div>
        <h1 className="text-3xl font-semibold">
          {tr('setup.ai.title', 'Configure AI model')}
        </h1>
        <p className="text-sm text-slate-400">
          {tr('setup.ai.subtitle', 'Select an LLM provider for the AI assistant. You can change this later.')}
        </p>
      </div>

      {/* provider grid */}
      <div className="grid gap-3 sm:grid-cols-3">
        {PROVIDER_CATALOG.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => handleProviderChange(p.id)}
            data-testid={`setup-provider-${p.id}`}
            data-chosen={selectedProvider === p.id}
            className="choice-card p-4 text-left"
          >
            <div className={`flex items-center gap-2 text-sm font-semibold ${unavailable[p.id] ? (selectedProvider === p.id ? 'text-slate-200' : 'text-slate-400') : ''}`}>
              <span className="text-lg">{p.icon}</span>
              {providerLabel(p, tr)}
            </div>
            {unavailable[p.id] && (
              <div className={`mt-1 text-[10px] ${selectedProvider === p.id ? 'text-slate-200' : 'text-slate-400'}`}>{tr('admin.aiModels.providerNotSetUp', 'Not set up')}</div>
            )}
          </button>
        ))}
      </div>

      {/* model config fields */}
      <div className="card space-y-4">
        {currentProviderDef.id === 'claude-code' && <ClaudeSubscriptionNotice unavailableReason={unavailableReason} />}
        {/* model selector — 2-tier dropdown */}
        <div>
          <div className="flex items-center justify-between">
            <label className="field-label">
              {tr('setup.ai.model', 'Model')}
            </label>
            {currentProviderDef.models.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAiCustomModel(!aiCustomModel)
                  if (aiCustomModel && currentProviderDef.models.length > 0) {
                    setAiModel(getDefaultModel(currentProviderDef.id))
                  }
                }}
                className="min-h-6 text-xs link-button text-slate-500"
              >
                {aiCustomModel ? tr('admin.aiModels.selectFromList', '← Select from list') : tr('admin.aiModels.customModel', 'Custom model name →')}
              </button>
            )}
          </div>
          {!aiCustomModel && currentProviderDef.models.length > 0 ? (
            <CustomDropdown
              options={modelDropdownOptions}
              value={aiModel}
              onChange={setAiModel}
              placeholder={tr('admin.aiModels.selectModel', 'Select model')}
            />
          ) : (
            <input
              type="text"
              value={aiModel}
              onChange={(e) => setAiModel(e.target.value)}
              placeholder={currentProviderDef.modelPlaceholder ?? tr('admin.aiModels.modelPlaceholder', 'e.g. gpt-6-luna')}
              className="field login-field w-full"
            />
          )}
          {currentProviderDef.modelHintKey && (
            <p className="mt-1 text-[10px] text-slate-500" data-testid="model-hint">{tr(currentProviderDef.modelHintKey, '')}</p>
          )}
        </div>

        {/* tool calling warning */}
        {(() => {
          const md = currentProviderDef.models.find((m) => m.name === aiModel)
          if (md && !md.functionCalling) {
            return (
              <div className="callout callout-warning text-xs flex items-center gap-2">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {tr('setup.ai.noToolCalling', 'This model does not support tool/function calling. AI assistant features may be limited.')}
              </div>
            )
          }
          return null
        })()}

        {/* API Key */}
        {currentProviderDef.needsApiKey && (
          <div>
            <label className="field-label">
              {tr('setup.ai.apiKey', 'API key env var')}
            </label>
            <input
              type="text"
              value={aiApiKeyEnv}
              onChange={(e) => setAiApiKeyEnv(e.target.value)}
              placeholder={keyVariablePlaceholder(currentProviderDef)}
              spellCheck={false}
              data-testid="setup-key-env"
              className="field login-field w-full font-mono"
            />
            {keyEnvMissing && (
              <p role="alert" data-testid="setup-key-env-missing" className="mt-1 text-xs text-notice-text-failed">
                {tr('admin.aiModels.apiKeyEnvMissing', 'Enter the name of the env var that holds the API key')}
              </p>
            )}
            {keyEnvRefused && (
              <p role="alert" data-testid="setup-key-env-refused" className="mt-1 text-xs text-notice-text-failed">
                {tr('admin.aiModels.apiKeyEnvRefused', 'Enter the name of the variable, not the key itself. The name is OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY or CLAUDE_CODE_OAUTH_TOKEN, or starts with KUBEAST_AI_KEY_ (capital letters, digits and _).')}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-500">
              {tr('setup.ai.apiKeyHint', 'Name of the ai-service environment variable that holds the key (Helm values ai.*ApiKey or a Secret via ai.apiKeysSecret). Keys are never stored in the database.')}
            </p>
          </div>
        )}

        {/* Base URL */}
        {currentProviderDef.needsBaseUrl && (
          <div>
            <label className="field-label">
              {tr('setup.ai.baseUrl', 'Base URL')}
            </label>
            <input
              type="text"
              value={aiBaseUrl}
              onChange={(e) => setAiBaseUrl(e.target.value)}
              placeholder={currentProviderDef.baseUrlPlaceholder || 'https://api.example.com/v1'}
              data-testid="setup-base-url"
              className="field login-field w-full"
            />
            <UrlFieldProblem problem={baseUrlProblem} testId="setup-base-url-problem" />
            {currentProviderDef.baseUrlHintKey && (
              <p className="mt-1 text-[10px] text-slate-500" data-testid="base-url-hint">{tr(currentProviderDef.baseUrlHintKey, '')}</p>
            )}
          </div>
        )}

        {/* Test connection */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={aiTesting || !aiModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
            title={unavailableReason ?? undefined}
            className="btn-row inline-flex items-center gap-1.5"
          >
            {aiTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            {tr('setup.ai.test', 'Test connection')}
          </button>

          {aiTestResult && (
            <span
              className={`text-xs font-medium ${
                aiTestResult.success ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {aiTestResult.success ? (
                <span className="flex items-center gap-1">
                  <Check className="h-3.5 w-3.5" />
                  {aiTestResult.message}
                </span>
              ) : (
                <span className="flex items-center gap-1">
                  <AlertCircle className="h-3.5 w-3.5" />
                  {aiTestResult.message}
                </span>
              )}
            </span>
          )}
        </div>
      </div>

      {/* error */}
      {aiError && (
        <div className="callout callout-critical text-xs block">
          {aiError}
        </div>
      )}

      {/* actions */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={handleSkipAi}
          className="min-h-6 link-button text-xs text-slate-500"
        >
          {tr('setup.ai.skip', 'Skip — use defaults')}
        </button>

        <button
          type="button"
          onClick={handleSaveModel}
          disabled={aiSaving || !aiModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
          title={unavailableReason ?? undefined}
          className="btn btn-primary"
        >
          {aiSaving ? (
            <span className="flex items-center gap-1.5">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tr('setup.ai.saving', 'Saving...')}
            </span>
          ) : (
            tr('setup.ai.save', 'Save & continue')
          )}
        </button>
      </div>
    </div>
  )
}
