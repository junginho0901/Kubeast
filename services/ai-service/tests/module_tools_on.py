"""The modules' AI tools as the chart gives them to ai-service: the aiTools of each contract in helm/kubeast/files/modules,
as they are (kubeast.moduleAITools writes them so, which tests/configmap_test.yaml of the chart holds), in
MODULE_AI_TOOLS, and the module named in MODULES_ON."""
import json
from pathlib import Path

import pytest
import yaml

from app.services.ai import module_ai_tools, tool_calls

CONTRACTS = Path(__file__).resolve().parents[3] / "helm" / "kubeast" / "files" / "modules"


def contract_tools() -> dict:
    """{module: its aiTools} of every contract that has them."""
    out = {}
    for path in sorted(CONTRACTS.glob("*.yaml")):
        contract = yaml.safe_load(path.read_text(encoding="utf-8"))
        if contract.get("aiTools"):
            out[contract["name"]] = contract["aiTools"]
    return out


def forget() -> None:
    module_ai_tools.clear()
    tool_calls.known_tools.cache_clear()


def turn_on(monkeypatch, tools=None, modules_on=None) -> dict:
    """Sets the environment the chart gives ai-service with the modules of `tools` on (every contract's by default)."""
    tools = contract_tools() if tools is None else tools
    monkeypatch.setenv("MODULE_AI_TOOLS", json.dumps(tools))
    monkeypatch.setenv("MODULES_ON", ",".join(tools) if modules_on is None else modules_on)
    forget()
    return tools


@pytest.fixture
def modules_on(monkeypatch):
    """Every module with AI tools on, as the chart turns it on; afterwards the environment and what was read of it are
    as before."""
    tools = turn_on(monkeypatch)
    yield tools
    monkeypatch.delenv("MODULE_AI_TOOLS", raising=False)
    monkeypatch.delenv("MODULES_ON", raising=False)
    forget()


@pytest.fixture
def modules_off(monkeypatch):
    """No module on, whatever the environment of the test run holds."""
    monkeypatch.delenv("MODULE_AI_TOOLS", raising=False)
    monkeypatch.delenv("MODULES_ON", raising=False)
    forget()
    yield
    forget()
