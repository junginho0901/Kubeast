"""networkPolicy.aiEgress.allowListOnly with provider claude-code (docs/cluster-requirements.md §15): Claude Code runs in
ai-service's container, so the chart's ai-service policy holds it (helm/kubeast/tests/networkpolicy_test.yaml), and what it
connects to is what Claude Code 2.1.330 (claude-agent-sdk 0.2.187) needs with the environment Kubeast gives it
(code.claude.com/docs/en/network-config "Network access requirements"): api.anthropic.com. The variable that turns off its
nonessential traffic (telemetry, error reports, feature flags, updates) is set, and nothing ai-service inherited can send
it elsewhere — another API address, a cloud provider, a gateway token — but the proxy settings it keeps."""
from app.services import claude_code

ELSEWHERE = {
    "ANTHROPIC_BASE_URL": "https://gateway.example.com", "ANTHROPIC_AUTH_TOKEN": "gw-token",
    "CLAUDE_CODE_USE_BEDROCK": "1", "CLAUDE_CODE_USE_VERTEX": "1", "CLAUDE_CODE_USE_FOUNDRY": "1",
    "ANTHROPIC_BEDROCK_BASE_URL": "https://bedrock.example.com", "ANTHROPIC_VERTEX_BASE_URL": "https://vertex.example.com",
    "DISABLE_TELEMETRY": "", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "",
}


def test_claude_code_is_sent_to_the_anthropic_api_only(monkeypatch, tmp_path):
    for name, value in ELSEWHERE.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.internal:3128")
    env = claude_code.child_env("sk-ant-oat01-token", str(tmp_path))
    assert env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] == "1" and env["DISABLE_AUTOUPDATER"] == "1"
    assert all(env[name] == "" for name in ELSEWHERE if name != "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
    assert "HTTPS_PROXY" not in env  # kept as inherited: a proxy listed in the policy is the way out, as the docs allow
    assert set(k for k, v in env.items() if v) <= {
        "HOME", "CLAUDE_CONFIG_DIR", claude_code.TOKEN_ENV, "DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
        "ENABLE_TOOL_SEARCH", "NODE_EXTRA_CA_CERTS"}
