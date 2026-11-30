"""The request body cap holds a body sent without a length (Transfer-Encoding: chunked) as it holds one that says its length."""

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.types import Receive, Scope, Send

from app.request_body_limit import RequestBodyLimit

CAP = 1000


def chunks(total: int, size: int = 128):
    """A body of `total` bytes in parts, which httpx sends chunked, with no Content-Length."""
    left = total
    while left > 0:
        n = min(size, left)
        left -= n
        yield b"x" * n


def echo_app() -> tuple[FastAPI, list[int]]:
    app = FastAPI()
    read: list[int] = []

    @app.post("/echo")
    async def echo(request: Request):
        body = await request.body()
        read.append(len(body))
        return {"bytes": len(body)}

    @app.post("/json")
    async def json_body(payload: dict):
        return {"keys": len(payload)}

    app.add_middleware(RequestBodyLimit, max_bytes=CAP)
    return app, read


def test_a_chunked_body_past_the_cap_is_a_413_and_the_route_gets_none_of_it():
    app, read = echo_app()
    res = TestClient(app).post("/echo", content=chunks(CAP + 1))
    assert res.status_code == 413
    assert res.json() == {"detail": "request body too large"}
    assert read == []


def test_a_chunked_body_up_to_the_cap_reaches_the_route_whole():
    app, read = echo_app()
    client = TestClient(app)
    for total in (0, 1, CAP - 1, CAP):
        res = client.post("/echo", content=chunks(total))
        assert res.status_code == 200, total
        assert res.json() == {"bytes": total}
    assert read == [0, 1, CAP - 1, CAP]


def test_a_chunked_body_past_the_cap_is_a_413_where_fastapi_reads_a_model():
    app, _ = echo_app()
    body = b'{"a": "' + b"x" * CAP + b'"}'
    res = TestClient(app).post("/json", content=iter([body[:300], body[300:]]), headers={"Content-Type": "application/json"})
    assert res.status_code == 413
    assert res.json() == {"detail": "request body too large"}


def test_a_length_past_the_cap_is_a_413_before_anything_is_read():
    app, read = echo_app()
    res = TestClient(app).post("/echo", content=b"x" * (CAP + 1))
    assert res.status_code == 413
    assert res.json() == {"detail": "request body too large"}
    assert read == []


def test_a_read_past_the_cap_outside_a_route_is_a_413_too():
    """An app with no FastAPI handler around its read (a mounted ASGI app, as the MCP server is)."""

    async def reads_everything(scope: Scope, receive: Receive, send: Send) -> None:
        more = True
        while more:
            message = await receive()
            more = message.get("more_body", False)
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/plain")]})
        await send({"type": "http.response.body", "body": b"read"})

    app = RequestBodyLimit(reads_everything, max_bytes=CAP)
    client = TestClient(app)
    assert client.post("/", content=chunks(CAP + 1)).status_code == 413
    assert client.post("/", content=chunks(CAP)).text == "read"


def test_ai_service_holds_a_chunked_body_to_its_cap():
    from main import app, MAX_REQUEST_BODY_BYTES

    res = TestClient(app).post(
        "/api/v1/ai/model-configs",
        content=chunks(MAX_REQUEST_BODY_BYTES + 1, 64 * 1024),
        headers={"Content-Type": "application/json"},
    )
    assert res.status_code == 413
    assert res.json()["detail"] == "request body too large"
