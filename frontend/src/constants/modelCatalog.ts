/**
 * Shared AI Model Catalog
 *
 * Provider → supported models mapping.
 * Used by both Setup.tsx and AdminAIModels.tsx for the 2-tier dropdown.
 */

/* ── A model's note: its catalog key under admin.aiModels.note and the English text ── */
export const MODEL_NOTES = {
  deprecated: 'deprecated',
  recommended: 'recommended',
  lowestCost: 'lowest cost',
  mostCapable: 'most capable',
  usesTheLeast: 'uses the least',
  legacy: 'legacy',
  tools7b: '7b, tools',
  tools14b: '14b, tools',
} as const
export type ModelNote = keyof typeof MODEL_NOTES

/** A note in the screen's language */
export const modelNoteText = (note: ModelNote, tr: (key: string, fallback: string) => string): string =>
  tr(`admin.aiModels.note.${note}`, MODEL_NOTES[note])

/** A provider's name in the screen's language: what Kubeast adds to a name ("Local", "Custom / Other") is
 * admin.aiModels.providerName.<id>; the id, which requests and saves carry, stays */
export const providerLabel = (p: ProviderDef, tr: (key: string, fallback: string) => string): string =>
  tr(`admin.aiModels.providerName.${p.id}`, p.label)

/** The hint of a model that takes no tools, in the screen's language */
export const noToolsText = (tr: (key: string, fallback: string) => string): string => tr('admin.aiModels.noTools', 'no tools')

/* ── Model definition ── */
export interface ModelDef {
  /** Model identifier sent to the API (e.g. "gpt-4o-mini") */
  name: string
  /** Short display label shown in the dropdown */
  label?: string
  /** A word or two shown after the label in the open list only (recommended, legacy …), so the closed field fits */
  note?: ModelNote
  /** Does this model support function/tool calling? */
  functionCalling: boolean
}

/* ── Provider definition ── */
export interface ProviderDef {
  id: string
  label: string
  icon: string
  /** Models pre-populated in the dropdown; the first is the provider's default (getDefaultModel) */
  models: ModelDef[]
  /** Does this provider need an API key? */
  needsApiKey: boolean
  /** Does this provider require a base URL? */
  needsBaseUrl: boolean
  /** Placeholder for the base URL field */
  baseUrlPlaceholder?: string
  /** i18n key of a line under the base URL field (the form a narrow field cuts off) */
  baseUrlHintKey?: string
  /** Default base URL filled in on selection */
  defaultBaseUrl?: string
  /** The env var key for resolving the API key at runtime */
  defaultApiKeyEnv: string
  /** Placeholder for the model field when the provider has no list (a name the user picks, e.g. an Azure deployment) */
  modelPlaceholder?: string
  /** i18n key of a line under the model field (what the provider calls the model) */
  modelHintKey?: string
}

/* ═══════════════════════════════════════
   Provider catalog
   ═══════════════════════════════════════ */
export const PROVIDER_CATALOG: ProviderDef[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    icon: '🤖',
    needsApiKey: true,
    needsBaseUrl: false,
    defaultApiKeyEnv: 'OPENAI_API_KEY',
    models: [
      // None that OpenAI shuts down before 2027 (developers.openai.com/api/docs/deprecations, read 2026-12-23)
      { name: 'gpt-6-luna', functionCalling: true },
      { name: 'gpt-6.3-astra', functionCalling: true },
      { name: 'gpt-6.2-astra', functionCalling: true },
      { name: 'gpt-6.2-sol', functionCalling: true },
      { name: 'gpt-6.1-sol', functionCalling: true },
      { name: 'gpt-6.1-terra', functionCalling: true },
      { name: 'gpt-6-astra', functionCalling: true },
      { name: 'gpt-6-sol', functionCalling: true },
      { name: 'gpt-5.6-sol', functionCalling: true },
      { name: 'gpt-5.6-terra', functionCalling: true },
      { name: 'gpt-5.6-luna', functionCalling: true },
      { name: 'gpt-5.5', functionCalling: true },
      { name: 'gpt-5.4', functionCalling: true },
      { name: 'gpt-5.4-mini', functionCalling: true },
      { name: 'gpt-4o', note: 'deprecated', functionCalling: true },
      { name: 'gpt-4o-mini', note: 'deprecated', functionCalling: true },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    icon: '🧠',
    needsApiKey: true,
    needsBaseUrl: false,
    defaultApiKeyEnv: 'ANTHROPIC_API_KEY',
    models: [
      { name: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'recommended', functionCalling: true },
      { name: 'claude-opus-5-5', label: 'Claude Opus 5.5', functionCalling: true },
      { name: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'lowestCost', functionCalling: true },
      { name: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', functionCalling: true },
      { name: 'claude-opus-5-6', label: 'Claude Opus 5.6', functionCalling: true },
      { name: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: 'mostCapable', functionCalling: true },
      { name: 'claude-fable-5-1', label: 'Claude Fable 5.1', functionCalling: true },
      { name: 'claude-opus-5', label: 'Claude Opus 5', functionCalling: true },
      { name: 'claude-sonnet-5', label: 'Claude Sonnet 5', functionCalling: true },
      { name: 'claude-fable-5', label: 'Claude Fable 5', functionCalling: true },
      { name: 'claude-opus-4-8', label: 'Claude Opus 4.8', functionCalling: true },
      { name: 'claude-opus-4-7', label: 'Claude Opus 4.7', functionCalling: true },
      { name: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', functionCalling: true },
      { name: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', functionCalling: true },
    ],
  },
  {
    // A Claude Pro/Max subscription's `claude setup-token` value through Claude Code (personal use only)
    id: 'claude-code',
    label: 'Claude subscription',
    icon: '🔑',
    needsApiKey: true,
    needsBaseUrl: false,
    defaultApiKeyEnv: 'CLAUDE_CODE_OAUTH_TOKEN',
    models: [
      { name: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'recommended', functionCalling: true },
      { name: 'claude-opus-5-5', label: 'Claude Opus 5.5', functionCalling: true },
      { name: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'usesTheLeast', functionCalling: true },
    ],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    icon: '💎',
    needsApiKey: true,
    needsBaseUrl: false,
    defaultApiKeyEnv: 'GEMINI_API_KEY',
    models: [
      // Google's own model codes, none it has shut down or sends on to another model (aistudio.google.com/docs/models and
      // /docs/deprecations, read 2026-12-23)
      { name: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (preview)', functionCalling: true },
      { name: 'gemini-helium', label: 'Gemini Helium', functionCalling: true },
      { name: 'gemini-4-carbon', label: 'Gemini 4 Carbon', functionCalling: true },
      { name: 'gemini-4-neon', label: 'Gemini 4 Neon', functionCalling: true },
      { name: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', functionCalling: true },
      { name: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', functionCalling: true },
      { name: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', functionCalling: true },
      { name: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', functionCalling: true },
      { name: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (preview)', functionCalling: true },
      { name: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', note: 'deprecated', functionCalling: true },
    ],
  },
  {
    id: 'azure',
    label: 'Azure OpenAI',
    icon: '☁️',
    needsApiKey: true,
    needsBaseUrl: true,
    // The v1 API (OpenAI-compatible, no api-version); the model is the deployment name, which each resource names itself.
    baseUrlPlaceholder: 'https://<resource>.openai.azure.com/openai/v1/',
    baseUrlHintKey: 'admin.aiModels.azureEndpointHint',
    // ai-service takes KUBEAST_AI_KEY_* for keys beyond the three built-in names (model_config_policy)
    defaultApiKeyEnv: 'KUBEAST_AI_KEY_AZURE',
    modelPlaceholder: 'my-gpt-deployment',
    modelHintKey: 'admin.aiModels.azureDeploymentHint',
    models: [],
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    icon: '🏠',
    needsApiKey: false,
    needsBaseUrl: true,
    defaultBaseUrl: 'http://localhost:11434',
    baseUrlPlaceholder: 'http://localhost:11434',
    defaultApiKeyEnv: '',
    models: [
      { name: 'qwen2.5', label: 'qwen2.5', note: 'tools7b', functionCalling: true },
      { name: 'qwen2.5:14b', label: 'qwen2.5:14b', note: 'tools14b', functionCalling: true },
      { name: 'llama3.3', functionCalling: true },
      { name: 'llama3.1', functionCalling: true },
      { name: 'llama3.2', functionCalling: true },
      { name: 'qwen2.5-coder', functionCalling: true },
      { name: 'mistral-nemo', functionCalling: true },
      { name: 'mistral', functionCalling: true },
      { name: 'gemma2', functionCalling: false },
    ],
  },
  {
    id: 'custom',
    label: 'Custom / Other',
    icon: '⚙️',
    needsApiKey: true,
    needsBaseUrl: true,
    baseUrlPlaceholder: 'https://api.example.com/v1',
    // none: OpenAI's key is not offered to another company's address
    defaultApiKeyEnv: '',
    models: [],
  },
]

/* ═══════════════════════════════════════
   Helpers
   ═══════════════════════════════════════ */

/** Get the ProviderDef for a given provider id */
export const getProvider = (id: string): ProviderDef | undefined =>
  PROVIDER_CATALOG.find((p) => p.id === id)

/** A provider that needs a key with no key variable named: ai-service then gives the setting no key, or OPENAI_API_KEY
 * for an openai setting, so Test and Save wait for a name */
export const keyVariableMissing = (p: ProviderDef, value: string): boolean => p.needsApiKey && !value.trim()

/** A text in the key variable field that is no name ai-service takes (model_config_policy.check_api_key_env), such as a
 * key pasted in place of its variable's name: nothing with it is sent */
export const keyVariableRefused = (value: string): boolean => {
  const name = value.trim()
  return name !== '' && !KEY_VARIABLES.includes(name) && !/^KUBEAST_AI_KEY_[A-Z0-9_]+$/.test(name)
}
const KEY_VARIABLES = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']

/** The key variable field's placeholder: the provider's own variable, else the form ai-service takes for another key */
export const keyVariablePlaceholder = (p: ProviderDef): string => p.defaultApiKeyEnv || 'KUBEAST_AI_KEY_<NAME>'

/** The provider's default: its first model, which a screen picks when the provider or the list is chosen */
export const getDefaultModel = (providerId: string): string => {
  const prov = getProvider(providerId)
  return prov?.models[0]?.name ?? ''
}

/** Get the label for a model, falling back to the model name */
export const getModelLabel = (providerId: string, modelName: string): string => {
  const prov = getProvider(providerId)
  const m = prov?.models.find((m) => m.name === modelName)
  return m?.label ?? modelName
}
