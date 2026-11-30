"""DEBUG is off unless set, and ai-service serves no API pages of its own (the gateway never routed them). conftest
replaces app.config, so the setting's default is read from the class as written."""
import ast
from pathlib import Path

SERVICE = Path(__file__).resolve().parents[1]
API_PAGES = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}


def _settings_default(name: str):
    tree = ast.parse((SERVICE / "app/config.py").read_text(encoding="utf-8"))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "Settings")
    field = next(n for n in cls.body if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) and n.target.id == name)
    return ast.literal_eval(field.value)


def test_debug_is_off_unless_set():
    assert _settings_default("DEBUG") is False


def test_no_api_pages_and_the_schema_still_reads_in_process():
    from main import app

    assert {getattr(route, "path", None) for route in app.routes} & API_PAGES == set()
    # app/metrics.py names each request's route from this schema
    assert "/api/v1/ai/health" in app.openapi()["paths"]
