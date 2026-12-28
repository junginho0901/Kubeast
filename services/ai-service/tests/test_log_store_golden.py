# The tool list the chat and an investigation are offered, recorded at the commit before the log store kind was read
# (UPDATE_LOG_STORE_GOLDEN=1 writes tests/fixtures/log_store_golden/ there): with logSearch off, on without a backend, or on
# with backend loki, each is the same bytes, with AI_CAUSE_DISCOVERY on and off.

import hashlib
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.ai import features
from app.services.ai.tools import K8S_READONLY_TOOLS
from tests.renamed_tools import earlier

GOLDEN = Path(__file__).parent / "fixtures" / "log_store_golden"
LOG_TOOLS = ("logsearch", "logs_query", "logs_labels", "logs_patterns")

FEATURES = {
    "off": {"logSearch": {"enabled": False}},
    "no_backend": {"logSearch": {"enabled": True, "clusters": ["c1"]}},
    "loki": {"logSearch": {"enabled": True, "clusters": ["c1"], "backend": "loki"}},
}


@pytest.fixture(autouse=True)
def _clear_cache():
    features.clear_cache()
    yield
    features.clear_cache()


async def _gated(feats):
    features.clear_cache()
    k8s = SimpleNamespace(get_features=AsyncMock(return_value=feats))
    return await features.gate_tools(list(K8S_READONLY_TOOLS), SimpleNamespace(cluster_name="c1", k8s_service=k8s))


def _record(tools):
    whole = json.dumps(tools, sort_keys=True)
    return {
        "all_sha256": hashlib.sha256(earlier(whole).encode()).hexdigest(),
        "names": [t["function"]["name"] for t in tools],
        "log_tools": {t["function"]["name"]: t for t in tools if t["function"]["name"] in LOG_TOOLS},
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("discovery", ["discovery_off", "discovery_on"])
@pytest.mark.parametrize("kind", sorted(FEATURES))
async def test_the_offered_tools_are_the_recorded_bytes(kind, discovery, monkeypatch):
    if discovery == "discovery_on":
        monkeypatch.setenv("AI_CAUSE_DISCOVERY", "true")
    else:
        monkeypatch.delenv("AI_CAUSE_DISCOVERY", raising=False)
    got = json.dumps(_record(await _gated(FEATURES[kind])), sort_keys=True, indent=1, ensure_ascii=False) + "\n"
    path = GOLDEN / f"{kind}-{discovery}.json"
    if os.environ.get("UPDATE_LOG_STORE_GOLDEN") == "1":
        GOLDEN.mkdir(parents=True, exist_ok=True)
        path.write_text(got)
        return
    assert path.read_text() == got
