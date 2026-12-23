# 0.8.4에서 0.8.5로 업그레이드

0.8.5는 ai-service, ModelConfig 컨트롤러, 콘솔 화면을 바꿉니다. 차트 값과 데이터베이스 표는 바뀌지 않으며, 기본 모델도 그대로입니다.

## 1. 업그레이드 전에 확인할 것

- Admin → AI Models의 키 변수 이름 칸에 키 값을 직접 입력한 적이 있다면, 이 릴리스의 노트와 보안 공지에서 할 일을 확인하세요.
- 저장한 Gemini 설정의 모델 이름을 확인하세요. 목록에서 `gemini-3.1-pro`, `gemini-3-flash`, `gemini-3.5-flash`, `gemini-2.5-flash`가 빠졌습니다. 저장한 설정의 이름은 그대로 남습니다. Test를 눌러 보고 실패하면 다른 모델을 고르세요.

## 2. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.5 \
  -n kubeast --reset-then-reuse-values
```

## 3. 바뀌는 것

- 키 변수 이름 칸에는 `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` 또는 `KUBEAST_AI_KEY_`로 시작하는 이름만 넣을 수 있습니다. 다른 글자가 들어 있으면 화면이 요청을 보내지 않습니다. ai-service는 이전에도 다른 이름을 거부했습니다.
- 모델 설정의 감사 기록(`ai.model_config.*`)을 읽는 스크립트가 있다면, 허용된 이름이 아닌 글자는 `api_key_env`와 `api_key_secret_key`에 `(not an allowed variable name)`으로, `api_key_secret_name`은 `(set)`으로 남습니다.
- `api_key_secret_name` 값은 지금도 설정과 함께 저장되고 AI 모델을 관리하는 사람에게 보입니다. 이 칸에는 Secret 이름만 넣으세요. 컨트롤러가 설정으로 옮기는 `ModelConfig` 리소스의 `spec.apiKeyEnv`도 마찬가지로 저장되고 보이므로 변수 이름만 넣으세요.
- ai-service의 422 응답은 보낸 내용을 `input`으로 되돌려 주지 않습니다.
- GPT-6·6.2·6.3 Astra와 GPT-6.1·6.2 Sol은 `https://api.openai.com/v1/responses`로 호출합니다. 다른 OpenAI 모델과 호스트가 같으므로 호스트로 정한 외부 통신 규칙은 바꾸지 않아도 됩니다.
- Claude 구독의 모델 목록은 바뀌지 않습니다.

## 4. 0.8.4로 되돌리기

`helm rollback` 외에 할 일은 없습니다. GPT-5.6, GPT-6 Astra, GPT-6.1, GPT-6.2, GPT-6.3을 쓰는 설정은 먼저 다른 모델로 바꾸세요. 0.8.4에서는 이 모델들로 도구를 쓸 수 없습니다.
