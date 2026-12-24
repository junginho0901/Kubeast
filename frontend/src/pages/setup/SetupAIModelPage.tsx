import { useMemo, useState, type MutableRefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/services/api'
import { AlertCircle, Bot, Check, Zap } from '@/components/ui/icons'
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
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { LinkButton } from '@/components/ui/LinkButton'
import Select, { type SelectOption } from '@/components/ui/Select'
import { SelectBox, SelectBoxGroup } from '@/components/ui/SelectBox'
import { TextField } from '@/components/ui/TextField'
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

  const modelDropdownOptions: SelectOption[] = useMemo(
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
        <Badge icon={<Bot className="text-fg-brand" />}>
          {tr('setup.ai.badge', 'AI configuration')}
        </Badge>
        <h1 className="text-screen-title">
          {tr('setup.ai.title', 'Configure AI model')}
        </h1>
        <p className="text-sm text-fg-neutral-muted">
          {tr('setup.ai.subtitle', 'Select an LLM provider for the AI assistant. You can change this later.')}
        </p>
      </div>

      {/* provider grid */}
      <SelectBoxGroup columns={3}>
        {PROVIDER_CATALOG.map((p) => (
          <SelectBox
            key={p.id}
            selected={selectedProvider === p.id}
            onSelect={() => handleProviderChange(p.id)}
            testId={`setup-provider-${p.id}`}
            className="!items-center"
            media={<span className="text-lg">{p.icon}</span>}
            title={<span className={`font-bold ${unavailable[p.id] && selectedProvider !== p.id ? 'text-fg-neutral-muted' : ''}`}>{providerLabel(p, tr)}</span>}
            description={unavailable[p.id] ? tr('admin.aiModels.providerNotSetUp', 'Not set up') : undefined}
          />
        ))}
      </SelectBoxGroup>

      {/* model config fields */}
      <Card className="space-y-4">
        {currentProviderDef.id === 'claude-code' && <ClaudeSubscriptionNotice unavailableReason={unavailableReason} />}
        {/* model selector — 2-tier dropdown */}
        <div className="relative">
          {currentProviderDef.models.length > 0 && (
            <LinkButton
              tone="neutral"
              size="xs"
              className="absolute right-0 top-0 min-h-6"
              onClick={() => {
                setAiCustomModel(!aiCustomModel)
                if (aiCustomModel && currentProviderDef.models.length > 0) {
                  setAiModel(getDefaultModel(currentProviderDef.id))
                }
              }}
            >
              {aiCustomModel ? tr('admin.aiModels.selectFromList', '← Select from list') : tr('admin.aiModels.customModel', 'Custom model name →')}
            </LinkButton>
          )}
          <Field label={tr('setup.ai.model', 'Model')}>
            {(ids) => (
              <>
                {!aiCustomModel && currentProviderDef.models.length > 0 ? (
                  <Select
                    size="large"
                    id={ids.id}
                    options={modelDropdownOptions}
                    value={aiModel}
                    onChange={setAiModel}
                    placeholder={tr('admin.aiModels.selectModel', 'Select model')}
                  />
                ) : (
                  <TextField
                    {...ids}
                    size="large"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder={currentProviderDef.modelPlaceholder ?? tr('admin.aiModels.modelPlaceholder', 'e.g. gpt-6-luna')}
                    className="w-full"
                  />
                )}
                {currentProviderDef.modelHintKey && (
                  <p className="text-t1 text-fg-neutral-subtle" data-testid="model-hint">{tr(currentProviderDef.modelHintKey, '')}</p>
                )}
              </>
            )}
          </Field>
        </div>

        {/* tool calling warning */}
        {(() => {
          const md = currentProviderDef.models.find((m) => m.name === aiModel)
          if (md && !md.functionCalling) {
            return (
              <Callout tone="warning" className="text-xs" icon={<AlertCircle />}>
                {tr('setup.ai.noToolCalling', 'This model does not support tool calling (Function Calling).')}
              </Callout>
            )
          }
          return null
        })()}

        {/* API Key */}
        {currentProviderDef.needsApiKey && (
          <Field
            label={tr('setup.ai.apiKey', 'API key env var')}
            hint={tr('setup.ai.apiKeyHint', 'Name of the ai-service environment variable that holds the key (Helm values ai.*ApiKey or a Secret via ai.apiKeysSecret). Keys are never stored in the database.')}
          >
            {(ids) => (
              <>
                <TextField
                  {...ids}
                  size="large"
                  mono
                  value={aiApiKeyEnv}
                  invalid={keyEnvMissing || !!keyEnvRefused}
                  onChange={(e) => setAiApiKeyEnv(e.target.value)}
                  placeholder={keyVariablePlaceholder(currentProviderDef)}
                  spellCheck={false}
                  data-testid="setup-key-env"
                  className="w-full"
                />
                {keyEnvMissing && (
                  <p role="alert" data-testid="setup-key-env-missing" className="text-xs text-fg-critical">
                    {tr('admin.aiModels.apiKeyEnvMissing', 'Enter the name of the env var that holds the API key')}
                  </p>
                )}
                {keyEnvRefused && (
                  <p role="alert" data-testid="setup-key-env-refused" className="text-xs text-fg-critical">
                    {tr('admin.aiModels.apiKeyEnvRefused', 'Enter the name of the variable, not the key itself. The name is OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY or CLAUDE_CODE_OAUTH_TOKEN, or starts with KUBEAST_AI_KEY_ (capital letters, digits and _).')}
                  </p>
                )}
              </>
            )}
          </Field>
        )}

        {/* Base URL */}
        {currentProviderDef.needsBaseUrl && (
          <Field label={tr('setup.ai.baseUrl', 'Base URL')}>
            {(ids) => (
              <>
                <TextField
                  {...ids}
                  size="large"
                  value={aiBaseUrl}
                  invalid={!!baseUrlProblem}
                  onChange={(e) => setAiBaseUrl(e.target.value)}
                  placeholder={currentProviderDef.baseUrlPlaceholder || 'https://api.example.com/v1'}
                  data-testid="setup-base-url"
                  className="w-full"
                />
                <UrlFieldProblem problem={baseUrlProblem} testId="setup-base-url-problem" />
                {currentProviderDef.baseUrlHintKey && (
                  <p className="text-t1 text-fg-neutral-subtle" data-testid="base-url-hint">{tr(currentProviderDef.baseUrlHintKey, '')}</p>
                )}
              </>
            )}
          </Field>
        )}

        {/* Test connection */}
        <div className="flex items-center gap-3">
          <ActionButton
            size="xsmall"
            onClick={handleTestConnection}
            loading={aiTesting}
            disabled={aiTesting || !aiModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
            title={unavailableReason ?? undefined}
            prefixIcon={<Zap className="h-3.5 w-3.5" />}
          >
            {tr('setup.ai.test', 'Test connection')}
          </ActionButton>

          {aiTestResult && (
            <span
              className={`text-xs font-medium ${
                aiTestResult.success ? 'text-fg-positive' : 'text-fg-critical'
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
      </Card>

      {/* error */}
      {aiError && (
        <Callout tone="critical" className="text-xs">
          {aiError}
        </Callout>
      )}

      {/* actions */}
      <div className="flex items-center justify-between">
        <LinkButton tone="neutral" size="xs" className="min-h-6" onClick={handleSkipAi}>
          {tr('setup.ai.skip', 'Skip: use defaults')}
        </LinkButton>

        <ActionButton
          variant="brandSolid"
          size="large"
          onClick={handleSaveModel}
          progressWords loading={aiSaving}
          disabled={aiSaving || !aiModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused}
          title={unavailableReason ?? undefined}
        >
          {aiSaving ? tr('setup.ai.saving', 'Saving…') : tr('setup.ai.save', 'Save & continue')}
        </ActionButton>
      </div>
    </div>
  )
}
