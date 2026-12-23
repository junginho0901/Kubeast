"""A failed call's text leaves ai-service without where an internal server is; tool-server's own reason, labels and CIDR stay."""
import logging

import httpx
import pytest

from app.services.ai.debug_dump import hide_addresses, public_error, safe_error
from app.services.tool_server_client import ToolFailed, ToolServerClient


def test_httpx_url_is_hidden_and_the_status_stays():
    err = Exception("Server error '500 Internal Server Error' for url 'http://tool-server:8086/tools/call'\n"
                    "For more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/500")
    shown = public_error(err)
    assert "tool-server" not in shown and "8086" not in shown
    assert "500 Internal Server Error' for url '<address>'" in shown
    assert "https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/500" in shown


def test_asyncio_connect_failure():
    assert public_error(OSError("[Errno 111] Connect call failed ('10.1.2.3', 5432)")) == "[Errno 111] Connect call failed <address>"


def test_ip_port_and_service_names():
    assert hide_addresses("unhealthy 10.1.2.3:9095 and loki.monitoring.svc.cluster.local") == "unhealthy <address> and <address>"
    assert hide_addresses("dial tcp 10.0.0.5:10250: connection refused") == "dial tcp <address>: connection refused"


def test_what_is_data_or_not_an_address_stays():
    for text in ['allowed 10.0.0.0/8 and 10.0.0.10/24', "model qwen2.5:72b missing", "see https://grafana.com/docs/mimir/latest/"]:
        assert hide_addresses(text) == text


def test_twice_is_the_same():
    text = "Connect call failed ('10.1.2.3', 5432) for url 'http://tool-server:8086/x'"
    once = hide_addresses(text)
    assert hide_addresses(once) == once


def test_the_original_goes_to_the_log_without_the_query(caplog):
    with caplog.at_level(logging.WARNING, logger="kubeast.ai"):
        logging.getLogger("kubeast.ai").propagate = True
        shown = public_error(Exception("Get 'http://10.1.2.3:9090/api?token=abc123' failed"))
    assert "10.1.2.3" not in shown
    logged = " ".join(r.getMessage() for r in caplog.records)
    assert "10.1.2.3:9090" in logged and "token=abc123" not in logged and "shown=" in logged


def test_no_log_line_when_nothing_changed(caplog):
    logging.getLogger("kubeast.ai").propagate = True
    with caplog.at_level(logging.WARNING, logger="kubeast.ai"):
        public_error(Exception("conflict: Deployment default/web is managed by Argo CD"))
    assert not caplog.records


def test_tool_server_reason_is_not_touched_again():
    reason = "forbidden: pods in 10.1.2.3:9100 range; Service 10.96.0.10 already allocated"
    assert public_error(ToolFailed(reason)) == reason
    assert public_error(Exception(reason)) != reason


@pytest.mark.asyncio
async def test_call_tool_raises_toolfailed_for_its_error_answers():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(409, json={"error": "refused 10.96.0.10"})

    c = ToolServerClient(authorization="Bearer t")
    c.client = httpx.AsyncClient(base_url="http://tool-server", transport=httpx.MockTransport(handler))
    with pytest.raises(ToolFailed):
        await c.call_tool("k8s_scale", {})
    c.client = httpx.AsyncClient(base_url="http://tool-server", transport=httpx.MockTransport(lambda r: httpx.Response(502, text="bad gateway")))
    with pytest.raises(httpx.HTTPStatusError):
        await c.call_tool("k8s_scale", {})


def test_safe_error_keeps_the_model_admin_text():
    assert "10.1.2.3:11434" in safe_error(Exception("Cannot connect to 10.1.2.3:11434"))


@pytest.mark.parametrize("unit", ["a-", "a.b-c", "10.1.2.3:9095 "])
def test_a_long_text_is_read_in_a_short_time(unit):
    import time
    text = unit * (65536 // len(unit))
    start = time.perf_counter()
    hide_addresses(text)
    assert time.perf_counter() - start < 0.5


def test_what_is_hidden_in_a_long_ordinary_text_is_the_same():
    text = ("pod web-1 on ip-10-0-1-5.ap-northeast-2.compute.internal restarted; see https://grafana.com/docs/x " * 3
            + "Get 'http://10.1.2.3:9090/q' failed " + "ok " * 5000)
    shown = hide_addresses(text)
    assert "10.1.2.3" not in shown and "https://grafana.com/docs/x" in shown and shown.count("<address>") == 1


def test_the_shown_text_in_the_log_has_no_secret_query_and_is_cut(caplog):
    logging.getLogger("kubeast.ai").propagate = True
    err = Exception("Get 'http://10.1.2.3:9090/api?token=abc123' failed; see https://example.com/x?sig=zzz9; "
                    "Authorization: Bearer abcdefghijklmnop12345 password=hunter2hunter2 " + "x" * 6000)
    with caplog.at_level(logging.WARNING, logger="kubeast.ai"):
        public_error(err)
    line = " ".join(r.getMessage() for r in caplog.records)
    shown = line.split("shown=", 1)[1]
    assert "abc123" not in shown and "zzz9" not in shown and "hunter2" not in shown and "abcdefghijklmnop12345" not in shown
    assert len(shown) <= 2100
