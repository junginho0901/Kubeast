"""The other fields a model form sends, in the audit row: a key of a published shape in a name, model, provider, header
name or address is not kept, an address loses its user part and query, and the usual values are kept as they are.
The values here are made up."""
import re
from pathlib import Path

import pytest

from app.services import model_config_audit
from tests.test_model_config_audit_values import ADMIN, _body, _create, _models, _test, _update, written  # noqa: F401

SHAPED = "sk-" + "Madeup0Value" * 3
PART = "madeupValueForThisTestOnly0042"
CATALOG = Path(__file__).resolve().parents[3] / "frontend" / "src" / "constants" / "modelCatalog.ts"


@pytest.mark.parametrize("route", [_create, _update, _test, _models])
@pytest.mark.parametrize("change", [
    {"name": SHAPED}, {"model": SHAPED}, {"provider": SHAPED}, {"extra_headers": {SHAPED: "v"}},
    {"extra_headers": SHAPED}, {"base_url": SHAPED}, {"base_url": f"https://llm.example/{SHAPED}/v1"},
    {"base_url": f"https://me:{PART}@llm.example/v1"}, {"base_url": f"https://llm.example/v1?key={PART}"},
], ids=["name", "model", "provider", "header", "headers as text", "url as a key", "url path", "url user", "url query"])
async def test_no_route_keeps_it(written, route, change):
    try:
        await route(_body(change))
    except Exception:  # refused or failed: the row is what matters
        pass
    assert written.rows
    text = written.text()
    assert SHAPED[:12] not in text and PART not in text


async def test_names_of_a_use_or_fallback_row_and_an_error_are_held_to_the_same(written):
    await model_config_audit.record("ai.model_config.fallbacks", ADMIN, None, SHAPED, extra={"from": [SHAPED, "ok"], "to": SHAPED},
                                    result="failure", error=f"model {SHAPED} is not found")
    row = written.rows[-1]
    hidden = model_config_audit.NOT_RECORDED
    assert row["after"] == {"from": [hidden, "ok"], "to": hidden} and row["target_id"] == hidden
    assert SHAPED not in row["error"] and row["error"].endswith("is not found")


def _catalog_values():
    found = re.findall(r"\b(?:id|name|defaultBaseUrl|baseUrlPlaceholder|modelPlaceholder):\s*'([^']+)'", CATALOG.read_text())
    assert len(found) > 20
    return found


@pytest.mark.parametrize("value", _catalog_values() + [
    "meta-llama/Llama-3.3-70B-Instruct-Turbo", "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude",
    "deploy-3f2b9c1e-8a4d-4f7b-9c2a-1b5e6d7f8a90", "sk-telecom-production-application-backend", "task-runner-model",
    "3f2b9c1e8a4d4f7b9c2a1b5e6d7f8a90", "ft:gpt-4o-mini:org:custom:AbC123dEf456",
])
def test_usual_names_and_models_are_kept(value):
    assert model_config_audit.safe_text(value) == value


@pytest.mark.parametrize("url", [
    "https://my-resource.openai.azure.com/openai/v1/",
    "https://9f8e7d6c5b4a39281706f5e4d3c2b1a0.gateway.example.com:8443/v1",
    "http://ollama.ai.svc.cluster.local:11434/v1",
    "https://llm.example/deploy-3f2b9c1e-8a4d-4f7b-9c2a-1b5e6d7f8a90/v1",
])
def test_usual_addresses_are_kept(url):
    assert model_config_audit.view({"base_url": url}) == {"base_url": url}


def test_a_view_passed_again_is_the_same():
    out = model_config_audit.view({"base_url": f"https://u:{PART}@llm.example/v1?k={PART}#f", "extra_headers": "x"})
    assert out == {"base_url": "https://***@llm.example/v1?***", "extra_headers": model_config_audit.NOT_RECORDED}
    assert model_config_audit.view(out) == out
