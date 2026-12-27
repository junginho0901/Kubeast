import { useEffect, useState, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ModelConfigResponse } from '@/services/api'
import { PROVIDER_CATALOG, getDefaultModel, getProvider, keyVariableMissing, keyVariableRefused, type ProviderDef } from '@/constants/modelCatalog'
import { urlProblem } from '@/utils/urlField'
import { sameStoreOrigin } from '@/utils/storeAddress'
import { announceCreated, announceDeleted, announceDone, clearDone } from '@/services/createdNoticeStore'
import { useResultFor } from '@/hooks/useResultFor'
import { buildOptions, contextTokensValue, listDefault, modelListError, modelOptions, splitLimits, type LimitsError } from './helpers'

// A JSON object of header names to values typed anew; undefined for anything else, the mask of a stored value included.
function readHeaders(text: string): Record<string, string> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    return Object.values(parsed).every((v) => typeof v === 'string' && v !== '***') ? (parsed as Record<string, string>) : undefined
  } catch {
    return undefined
  }
}

export function useModelForm() {
  const { t } = useTranslation()
  const qc = useQueryClient()

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editedConfig, setEditedConfig] = useState<ModelConfigResponse | null>(null)
  const [isCreating, setIsCreating] = useState(false)

  const [formName, setFormName] = useState('')
  const [formProvider, setFormProvider] = useState('openai')
  const [formModel, setFormModel] = useState('')
  const [formCustomModel, setFormCustomModel] = useState(false)
  const [formBaseUrl, setFormBaseUrl] = useState('')
  // Name of the ai-service env var that holds the provider key (keys are never stored)
  const [formApiKeyEnv, setFormApiKeyEnv] = useState(PROVIDER_CATALOG[0].defaultApiKeyEnv)
  const [formEnabled, setFormEnabled] = useState(true)
  const [formIsDefault, setFormIsDefault] = useState(false)
  const [formTier, setFormTier] = useState<'default' | 'economy'>('default')
  // 로컬/셀프호스트 모델용 고급 설정
  const [formCaCert, setFormCaCert] = useState('')          // 자체 서명 CA (PEM)
  const [formOptions, setFormOptions] = useState('')        // 생성 옵션 (JSON 문자열)
  const [formOptionsError, setFormOptionsError] = useState<string | null>(null)
  // the model's own limits (options.max_tokens, options.tool_result_chars), for every provider
  const [formMaxTokens, setFormMaxTokens] = useState('')
  const [formToolResultChars, setFormToolResultChars] = useState('')
  const [formLimitsError, setFormLimitsError] = useState<LimitsError | null>(null)
  // the model's context window in tokens (the answer's context percentage is drawn only when it is set)
  const [formContextTokens, setFormContextTokens] = useState('')
  const [formContextError, setFormContextError] = useState(false)
  // the extra headers typed again, asked only when the stored ones would otherwise go to another provider or address
  const [formHeaders, setFormHeaders] = useState('')

  const [testing, setTesting] = useState(false)
  // the Test answer, of the values it tested (provider, model, base URL, key variable, CA, options): an edit of any drops it
  const [testResult, setTestResult] = useResultFor<{ success: boolean; message: string }>(
    [formProvider, formModel, formBaseUrl, formApiKeyEnv.trim(), formCaCert.trim(), formOptions.trim()],
  )


  const { data: configs, isLoading, error: configsError, refetch: refetchConfigs } = useQuery({
    queryKey: ['model-configs'],
    queryFn: () => api.listModelConfigs(),
  })

  const invalidateModelQueries = () => {
    qc.invalidateQueries({ queryKey: ['model-configs'] })
    qc.invalidateQueries({ queryKey: ['ai-config'] })
  }

  const createMutation = useMutation({
    mutationFn: (data: any) => api.createModelConfig(data),
    onSuccess: (_, data) => {
      invalidateModelQueries()
      announceCreated(window.location.pathname, [{ kind: 'AIModel', name: String(data.name) }])
      resetForm()
    },
  })

  const updateMutation = useMutation({
    onMutate: () => clearDone(),
    mutationFn: ({ id, data }: { id: number; data: any }) => api.updateModelConfig(id, data),
    onSuccess: (_, { id, data }) => {
      invalidateModelQueries()
      announceDone(window.location.pathname, 'admin.aiModels.saved', 'Saved model {{name}}', { name: data.name ?? configs?.find((c) => c.id === id)?.name ?? id })
      resetForm()
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.deleteModelConfig(id),
    onSuccess: (_, id) => {
      invalidateModelQueries()
      announceDeleted(window.location.pathname, { kind: 'AIModel', name: configs?.find((c) => c.id === id)?.name ?? String(id) })
    },
  })

  const activateMutation = useMutation({
    mutationFn: (id: number) => api.updateModelConfig(id, { is_default: true }),
    onSuccess: invalidateModelQueries,
  })

  const currentProviderDef: ProviderDef = getProvider(formProvider) ?? PROVIDER_CATALOG[0]
  // as ai-service decides it (model_config_policy.check_headers_stay)
  const storedHeaders = editingId != null && editedConfig?.id === editingId ? Object.keys(editedConfig.extra_headers ?? {}) : []
  const oldBaseUrl = (editedConfig?.base_url ?? '').trim()
  const headersMoved = storedHeaders.length > 0 && (formProvider !== editedConfig!.provider
    || (formBaseUrl.trim() !== oldBaseUrl && !sameStoreOrigin(oldBaseUrl, formBaseUrl)))
  const newHeaders = headersMoved ? readHeaders(formHeaders) : undefined
  const headersProblem = headersMoved && !newHeaders
  // checked as ai-service checks it, so a half-typed address asks the provider for nothing and Test and Save wait
  const baseUrlProblem = currentProviderDef.needsBaseUrl ? urlProblem(formBaseUrl) : null
  const keyEnvMissing = keyVariableMissing(currentProviderDef, formApiKeyEnv)
  // the field shows only for a provider that needs a key; without it the name is left out of what is sent
  const keyEnvRefused = currentProviderDef.needsApiKey && keyVariableRefused(formApiKeyEnv)
  // The provider's own model list for the open form; the built-in list when it cannot be had.
  // Typed values are asked 500 ms after the last key; values set in one go (provider, opened model, reset) at once.
  const [listBaseUrl, setListBaseUrl] = useState(formBaseUrl)
  const [listApiKeyEnv, setListApiKeyEnv] = useState(formApiKeyEnv)
  const [listCaCert, setListCaCert] = useState(formCaCert.trim())
  useEffect(() => {
    const id = setTimeout(() => {
      setListBaseUrl(formBaseUrl)
      setListApiKeyEnv(formApiKeyEnv)
      setListCaCert(formCaCert.trim())
    }, 500)
    return () => clearTimeout(id)
  }, [formBaseUrl, formApiKeyEnv, formCaCert])
  const formOpen = isCreating || editingId != null
  const providerModels = useQuery({
    queryKey: ['provider-models', formProvider, listBaseUrl, listApiKeyEnv, listCaCert],
    queryFn: () => api.listProviderModels({ provider: formProvider, base_url: listBaseUrl || undefined, api_key_env: listApiKeyEnv || undefined, ca_cert: listCaCert || undefined }),
    enabled: formOpen && formProvider !== 'custom' && formProvider !== 'claude-code' && !urlProblem(listBaseUrl) && !keyVariableRefused(listApiKeyEnv),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const fetchedModels = providerModels.data?.models
  const currentModelOptions = useMemo(
    () => modelOptions(currentProviderDef, fetchedModels, (key, fallback) => t(key, { defaultValue: fallback })),
    [currentProviderDef, fetchedModels, t],
  )
  // A new config starts on the provider's default when the provider lists it, else on the first listed model;
  // an edited config keeps its stored model.
  useEffect(() => {
    if (isCreating && !formCustomModel && fetchedModels?.length && !fetchedModels.some((m) => m.name === formModel)) {
      setFormModel(listDefault(formProvider, fetchedModels.map((m) => m.name)))
    }
  }, [isCreating, formCustomModel, fetchedModels, formModel, formProvider])
  const modelList = {
    noList: formProvider === 'claude-code',  // Claude Code has no model list API
    loading: providerModels.isFetching,
    fromProvider: Boolean(fetchedModels?.length),
    count: fetchedModels?.length ?? 0,
    error: modelListError(providerModels.data?.error, providerModels.error),
  }

  const resetForm = () => {
    setEditedConfig(null)
    setFormHeaders('')
    createMutation.reset()
    updateMutation.reset()
    setEditingId(null)
    setIsCreating(false)
    setFormName('')
    setFormProvider('openai')
    setFormModel('')
    setFormCustomModel(false)
    setFormBaseUrl('')
    setListBaseUrl('')
    setFormApiKeyEnv(PROVIDER_CATALOG[0].defaultApiKeyEnv)
    setListApiKeyEnv(PROVIDER_CATALOG[0].defaultApiKeyEnv)
    setFormEnabled(true)
    setFormIsDefault(false)
    setFormTier('default')
    setFormCaCert('')
    setListCaCert('')
    setFormOptions('')
    setFormOptionsError(null)
    setFormMaxTokens('')
    setFormToolResultChars('')
    setFormContextTokens('')
    setFormContextError(false)
    setFormLimitsError(null)
    setTestResult(null)
  }

  const openEditForm = (cfg: ModelConfigResponse) => {
    const provDef = getProvider(cfg.provider)
    const isKnown = provDef?.models.some((m) => m.name === cfg.model) ?? false
    setIsCreating(false)
    setEditingId(cfg.id)
    setEditedConfig(cfg)
    setFormHeaders('')
    setFormName(cfg.name)
    setFormProvider(cfg.provider)
    setFormModel(cfg.model)
    setFormCustomModel(!isKnown)
    setFormBaseUrl(cfg.base_url || '')
    setListBaseUrl(cfg.base_url || '')
    setFormApiKeyEnv(cfg.api_key_env || provDef?.defaultApiKeyEnv || '')
    setListApiKeyEnv(cfg.api_key_env || provDef?.defaultApiKeyEnv || '')
    setFormEnabled(cfg.enabled)
    setFormIsDefault(cfg.is_default)
    setFormTier(cfg.tier === 'economy' ? 'economy' : 'default')
    setFormCaCert(cfg.ca_cert || '')
    setListCaCert((cfg.ca_cert || '').trim())
    const limits = splitLimits(cfg.options)
    setFormOptions(limits.rest ? JSON.stringify(limits.rest, null, 2) : '')
    setFormOptionsError(null)
    setFormMaxTokens(limits.maxTokens)
    setFormToolResultChars(limits.toolResultChars)
    setFormLimitsError(null)
    setFormContextTokens(cfg.context_tokens == null ? '' : String(cfg.context_tokens))
    setFormContextError(false)
    setTestResult(null)
  }

  const openCreateForm = () => {
    resetForm()
    setIsCreating(true)
  }

  const handleProviderChange = (newProvider: string) => {
    setFormProvider(newProvider)
    const prov = getProvider(newProvider)
    if (prov) {
      setFormModel(getDefaultModel(newProvider))
      setFormCustomModel(false)
      setFormBaseUrl(prov.defaultBaseUrl ?? '')
      setListBaseUrl(prov.defaultBaseUrl ?? '')
      setFormApiKeyEnv(prov.defaultApiKeyEnv ?? '')
      setListApiKeyEnv(prov.defaultApiKeyEnv ?? '')
      setListCaCert(formCaCert.trim())
      setTestResult(null)
    }
  }

  // The options a save stores (the JSON field and the two limits), or undefined once the form says why it cannot
  const readOptions = (): { options: Record<string, unknown> | null } | undefined => {
    const optsRaw = formOptions.trim()
    let rest: Record<string, unknown> | null = null
    if (optsRaw) {
      try {
        const parsed = JSON.parse(optsRaw)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          setFormOptionsError(t('admin.aiModels.optionsNotObject', { defaultValue: 'Options must be a JSON object, e.g. {"temperature": 0.7}' }))
          return undefined
        }
        rest = parsed
        setFormOptionsError(null)
      } catch {
        setFormOptionsError(t('admin.aiModels.optionsInvalidJson', { defaultValue: 'Invalid JSON. Check the brackets and quotes.' }))
        return undefined
      }
    }
    const built = buildOptions(rest, formMaxTokens, formToolResultChars)
    if ('error' in built) {
      setFormLimitsError(built.error)
      return undefined
    }
    setFormLimitsError(null)
    return built
  }

  const handleSubmit = () => {
    if (keyEnvMissing || keyEnvRefused || headersProblem) return
    const payload: Record<string, any> = {
      name: formName,
      provider: formProvider,
      model: formModel,
      base_url: formBaseUrl || (editingId ? null : undefined),  // emptied while editing: take it away
      enabled: formEnabled,
      is_default: formIsDefault,
      tier: formTier,
    }
    if (newHeaders) payload.extra_headers = newHeaders
    if (currentProviderDef.needsApiKey !== false) {
      payload.api_key_env = formApiKeyEnv.trim() || null
    }
    // 자체 서명 CA (PEM)
    if (formCaCert.trim()) {
      payload.ca_cert = formCaCert.trim()
    } else if (editingId) {
      payload.ca_cert = null  // 편집 중 비우면 제거
    }
    // 생성 옵션(JSON) — 파싱 검증
    const built = readOptions()
    if (!built) return
    if (built.options) {
      payload.options = built.options
    } else if (editingId) {
      payload.options = null  // 편집 중 비우면 제거
    }
    const context = contextTokensValue(formContextTokens)
    setFormContextError(context === null)
    if (context === null) return
    if (context !== undefined) {
      payload.context_tokens = context
    } else if (editingId) {
      payload.context_tokens = null  // emptied while editing: take it away
    }
    if (editingId) {
      updateMutation.mutate({ id: editingId, data: payload })
    } else {
      createMutation.mutate(payload)
    }
  }

  const handleTest = async () => {
    if (keyEnvMissing) {
      setTestResult({ success: false, message: t('admin.aiModels.apiKeyEnvMissing', { defaultValue: 'Enter the name of the env var that holds the API key' }) })
      return
    }
    if (keyEnvRefused) return // said under the field
    // the chat sends the saved options with every call, so the test sends them too
    const built = readOptions()
    if (!built) return
    // and what a saved model holds that this form does not show: its TLS choice and extra headers (their values come masked;
    // ai-service reads them by the model's id)
    const saved = configs?.find((c) => c.id === editingId)
    const hidden = saved && {
      tls_verify: saved.tls_verify,
      ...(Object.keys(saved.extra_headers ?? {}).length > 0 && { extra_headers: saved.extra_headers, config_id: saved.id }),
    }
    setTesting(true)
    setTestResult(null)
    try {
      const result = await api.testModelConnection({
        provider: formProvider,
        model: formModel,
        base_url: formBaseUrl || undefined,
        api_key_env: keyVariableRefused(formApiKeyEnv) ? undefined : formApiKeyEnv.trim() || undefined,
        ca_cert: formCaCert.trim() || undefined,
        options: built.options ?? undefined,
        ...hidden,
      })
      setTestResult(result)
    } catch (e: any) {
      // ai-service says why in detail (e.g. the key variable is not set); axios' message only has the status
      const detail = e?.response?.data?.detail
      setTestResult({ success: false, message: (typeof detail === 'string' && detail) || e?.message || t('admin.aiModels.testFailed', { defaultValue: 'The connection test failed. Check the model settings.' }) })
    } finally {
      setTesting(false)
    }
  }

  const isSaving = createMutation.isPending || updateMutation.isPending
  // why the last Create or Update was refused; the form stays open with it
  const saveError = createMutation.error ?? updateMutation.error

  return {
    configs,
    isLoading,
    configsError,
    refetchConfigs,
    editingId,
    isCreating,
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
    deleteMutation,
    activateMutation,
    resetForm,
    openEditForm,
    openCreateForm,
    handleProviderChange,
    handleSubmit,
    handleTest,
  }
}

export type ModelFormState = ReturnType<typeof useModelForm>
