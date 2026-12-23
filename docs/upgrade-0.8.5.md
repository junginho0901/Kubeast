# Upgrading from 0.8.4 to 0.8.5

0.8.5 changes ai-service, the ModelConfig controller and the console. No chart value and no database table changes, and the default models stay as they were.

## 1. Before you upgrade

- If someone ever typed a key itself into the key variable field of Admin → AI Models, read this release's notes and security advisory for what to do.
- Check the model name of a saved Gemini setting. The list no longer has `gemini-3.1-pro`, `gemini-3-flash`, `gemini-3.5-flash` and `gemini-2.5-flash`. The setting keeps its name; press Test on it, and choose another model if the test fails.

## 2. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.5 \
  -n kubeast --reset-then-reuse-values
```

## 3. What changes

- The key variable field takes `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or a name starting with `KUBEAST_AI_KEY_`. The screen sends nothing while the field holds anything else. ai-service refused other names before, too.
- A script that reads audit rows of model settings (`ai.model_config.*`) sees `(not an allowed variable name)` in `api_key_env` and `api_key_secret_key` for any other text, and `(set)` in `api_key_secret_name`.
- `api_key_secret_name` itself is still stored with the setting and shown to people who may manage AI models. Put only a Secret's name there. The same goes for `spec.apiKeyEnv` of a `ModelConfig` resource, which the controller copies into the setting: put only a variable's name there.
- A 422 answer of ai-service no longer repeats the request in `input`.
- GPT-6, 6.2 and 6.3 Astra and GPT-6.1 and 6.2 Sol are called at `https://api.openai.com/v1/responses`. The host is the one the other OpenAI models use, so an egress rule by host needs no change.
- The Claude subscription's model list does not change.

## 4. Rolling back to 0.8.4

`helm rollback` needs no other step. First move any setting that uses GPT-5.6, GPT-6 Astra, GPT-6.1, GPT-6.2 or GPT-6.3 to another model: 0.8.4 cannot use tools with them.
