"""The card and the approval of a write hold to write_args: no card for an argument a write does not have, an undo card
that names its revision, and an older card that does not hold to it is not run."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai import streaming, write_args

WEB = {"resource_type": "deployment", "resource_name": "web", "namespace": "shop"}


class _Service:
    def __init__(self, *revisions):
        self.revisions, self.calls = list(revisions), []

    async def _call_tool_server(self, name, args):
        self.calls.append((name, args))
        if not self.revisions:
            return "Error: forbidden"
        if args["resource_type"] not in ("replicasets", "controllerrevisions"):
            return json.dumps({"results": ["app=web"]})
        if args.get("label_selector") != "app=web":
            return json.dumps({"status": "too_large"})  # every ReplicaSet of a namespace is more than 1 MiB
        return json.dumps({"results": [self.revisions]})


@pytest.mark.asyncio
async def test_an_undo_card_is_given_the_previous_revision_and_the_current_one():
    args = {**WEB, "action": "undo"}
    service = _Service(4, 5)
    assert await write_args.pin_undo(service, args) is None
    assert args["revision"] == 4 and args[write_args.AT_CARD] == 5
    assert {name for name, _ in service.calls} == {"k8s_jq_query"}
    assert [a["resource_type"] for _, a in service.calls] == ["deployment", "replicasets"]
    assert write_args.run_args(args) == {**WEB, "action": "undo", "revision": 4}


@pytest.mark.asyncio
async def test_an_undo_whose_revision_cannot_be_read_gets_no_card_unless_it_names_one():
    args = {**WEB, "action": "undo"}
    assert "could not be read" in await write_args.pin_undo(_Service(), args)
    assert "revision" not in args
    named = {**WEB, "action": "undo", "revision": 2}
    assert await write_args.pin_undo(_Service(), named) is None
    assert named == {**WEB, "action": "undo", "revision": 2}


@pytest.mark.asyncio
async def test_a_first_revision_has_nothing_to_undo_to():
    assert "no earlier revision" in await write_args.pin_undo(_Service(1), {**WEB, "action": "undo"})


@pytest.mark.asyncio
async def test_a_rollout_since_the_card_is_said_at_approval():
    args = {**WEB, "action": "undo", "revision": 4, write_args.AT_CARD: 5}
    assert await write_args.moved_since(_Service(4, 5), args) is None
    said = await write_args.moved_since(_Service(5, 6), args)
    assert "revision 5 then and at 6" in said and "revision 4" in said
    assert "could not be checked" in await write_args.moved_since(_Service(), args)


def test_an_older_undo_card_without_a_revision_is_not_run():
    args = {**WEB, "action": "undo"}
    assert "names no revision" in write_args.refusal("k8s_rollout", args, "prod", stored=True)
    assert write_args.refusal("k8s_rollout", {**args, "revision": 3, write_args.AT_CARD: 4}, "prod", stored=True) is None
    assert write_args.AT_CARD in write_args.refusal("k8s_rollout", {**args, write_args.AT_CARD: 4}, "prod")


@pytest.mark.asyncio
async def test_the_chat_makes_no_card_for_an_argument_the_write_does_not_have(monkeypatch):
    from app.services.ai import permissions

    monkeypatch.setattr(permissions, "tool_refusal", lambda *a: None)
    monkeypatch.setattr(permissions, "may_request_approval", lambda *a: True)
    monkeypatch.setattr(permissions, "effective_cluster", lambda service: "prod")

    class _DB:
        async def create_tool_approval(self, **kwargs):
            raise AssertionError("a card was made")

    service = SimpleNamespace(tool_server=SimpleNamespace(last_access=None, last_requests=None, last_redacted=None))
    args = {"resource_type": "pods", "namespace": "shop", "all": True, "label_selector": "app=old"}
    events, _entry, said = await streaming._call_tool(
        service, _DB(), SimpleNamespace(user_id="u1"), "s1", [], SimpleNamespace(cache={}), "k8s_delete_resource", args,
        iteration=1, audit_actor=None, audit_http=None)
    assert json.loads(said)["status"] == "invalid_arguments" and "label_selector" in said
    assert not any("approval_required" in e for e in events)


@pytest.mark.asyncio
@pytest.mark.parametrize("namespace", ["shop", ""])
@pytest.mark.parametrize("target", [{"all": True}, {"resource_name": "x"}], ids=["every", "by-name"])
@pytest.mark.parametrize("resource_type", ["all", "api-extensions", "gateway-api", "pods,all"])
async def test_the_chat_makes_no_card_for_a_write_of_a_category(monkeypatch, resource_type, target, namespace):
    from app.services.ai import permissions

    monkeypatch.setattr(permissions, "tool_refusal", lambda *a: None)
    monkeypatch.setattr(permissions, "may_request_approval", lambda *a: True)
    monkeypatch.setattr(permissions, "effective_cluster", lambda service: "prod")

    class _DB:
        async def create_tool_approval(self, **kwargs):
            raise AssertionError("a card was made")

    service = SimpleNamespace(tool_server=SimpleNamespace(last_access=None, last_requests=None, last_redacted=None))
    args = {"resource_type": resource_type, "namespace": namespace, **target}
    events, _entry, said = await streaming._call_tool(
        service, _DB(), SimpleNamespace(user_id="u1"), "s1", [], SimpleNamespace(cache={}), "k8s_delete_resource", args,
        iteration=1, audit_actor=None, audit_http=None)
    assert json.loads(said)["status"] == "invalid_arguments" and "is a kubectl category" in said
    assert not any("approval_required" in e for e in events)
