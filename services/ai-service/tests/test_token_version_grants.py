"""A sign-in token marked "gl" holds none of its grants (the cookie cannot hold those of a person with many clusters): the
grants come from the answer of the token-version lookup. The conditions that keep that from granting more than the person
has (services/pkg/auth grants_lookup_test.go holds the same on the Go side):
  1. the answer's grants are the only grants of such a token, never joined with the token's;
  2. a token with no mark and a system token never take grants from the answer (a marked API-key token takes those of its own key);
  3. a marked token with no answer that has grants is granted nothing;
  4. an outage is bridged by an answer read within the stale window that had the grants, and by nothing else."""
import json
import os
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException

from app import security

ANSWER = {
    "matrix": {"c1": ("resource.*.read",), "c2": ("menu.dashboard",)},
    "roles": {"c1": "Read", "c2": "Read"},
    "namespaces": {"c2": ("web",)},
}


class FakeSession:
    """Stands in for auth-service's lookup: the version, the signed-out sign-ins and the grants it sends."""

    def __init__(self, grants=ANSWER):
        self.grants = grants
        self.error = None
        self.calls = 0

    def __call__(self, token, user_id):
        self.calls += 1
        if self.error is not None:
            raise self.error
        return 3, frozenset(), self.grants


@pytest.fixture
def session(monkeypatch):
    fake = FakeSession()
    monkeypatch.setattr(security, "_fetch_session", fake)
    # a token that needs no grants is read through _fetch_token_version, as before
    monkeypatch.setattr(security, "_fetch_token_version", lambda token, user_id: fake(token, user_id)[:2])
    monkeypatch.setattr(security, "AUTH_TOKEN_VERSION_URL", "http://auth-service.test/tv")
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(security, "_jwk_client", type("JWK", (), {"get_signing_key_from_jwt": lambda self, _t: type("K", (), {"key": key.public_key()})})())
    security._tv_cache.clear()
    security._tv_paused.clear()
    fake.key = key
    yield fake
    security._tv_cache.clear()
    security._tv_paused.clear()


def _token(key, **extra):
    now = int(time.time())
    claims = {"sub": "u1", "email": "u1@example.com", "role": "Member", "permissions": {}, "tv": 3, "auth_time": now,
              "iss": security.JWT_ISSUER, "aud": security.JWT_AUDIENCE, "iat": now, "exp": now + 300}
    claims.update(extra)
    return jwt.encode(claims, key, algorithm="RS256")


def _marked(session, **extra):
    return _token(session.key, gl=1, **extra)


def test_grants_by_lookup_claim_table():
    assert security.grants_by_lookup({"gl": 1})
    assert security.grants_by_lookup({"gl": True})
    assert security.grants_by_lookup({"gl": 1.0})
    assert not security.grants_by_lookup({})
    assert not security.grants_by_lookup({"gl": 2})
    assert not security.grants_by_lookup({"gl": "1"})
    assert not security.grants_by_lookup({"gl": False})
    assert security.grants_by_lookup({"gl": 1, "akid": "key-1"})
    assert security.grants_by_lookup({"gl": 1, "akid": "oauth:g1"})
    assert not security.grants_by_lookup({"akid": "key-1"})
    assert not security.grants_by_lookup({"gl": 1, "sys": "investigator"})


def test_the_answer_cases_equal_the_go_reader():
    """services/pkg/auth fetchTokenVersion runs the same file (TestFetchTokenVersion_FixtureCases)."""
    path = os.path.join(os.path.dirname(__file__), "fixtures", "token_version_grants_cases.json")
    with open(path, encoding="utf-8") as f:
        cases = json.load(f)["cases"]
    assert cases
    for case in cases:
        got = security._grants_of(case["body"])
        if case["want"] is None:
            assert got is None, case["name"]
            continue
        assert {k: sorted(v) for k, v in got["matrix"].items()} == {k: sorted(v) for k, v in case["want"]["matrix"].items()}, case["name"]
        assert got["roles"] == case["want"]["roles"], case["name"]
        assert {k: sorted(v) for k, v in got["namespaces"].items()} == {k: sorted(v) for k, v in case["want"]["namespaces"].items()}, case["name"]


# condition 1
def test_a_marked_token_takes_only_the_answers_grants(session):
    token = _marked(session, permissions={"evil": ["*"], "c1": ["resource.pod.delete"]}, ns={"evil": ["kube-system"]})
    payload = security.decode_access_token(token)
    assert set(payload.matrix) == {"c1", "c2"}
    assert payload.has_permission_for_cluster("resource.pod.read", "c1")
    assert not payload.has_permission_for_cluster("resource.pod.delete", "c1")
    assert not payload.has_permission_for_cluster("anything", "evil")
    assert payload.namespaces == {"c2": ("web",)}
    # a second request is served from the cache with the same grants
    again = security.decode_access_token(token)
    assert set(again.matrix) == {"c1", "c2"} and session.calls == 1


def test_the_next_answers_grants_replace_the_old_ones(session, monkeypatch):
    token = _marked(session)
    security.decode_access_token(token)
    session.grants = {"matrix": {"c3": ("menu.dashboard",)}, "roles": {"c3": "Read"}, "namespaces": {}}
    monkeypatch.setattr(security, "TOKEN_VERSION_CACHE_SECONDS", 0.0)
    payload = security.decode_access_token(token)
    assert set(payload.matrix) == {"c3"}


# condition 2
def test_a_marked_key_token_takes_the_answers_grants_and_an_unmarked_one_keeps_its_own(session):
    for akid in ("key-1", "oauth:g1"):
        marked = security.decode_access_token(_marked(session, akid=akid, permissions={"c9": ["*"]}))
        assert set(marked.matrix) == {"c1", "c2"} and marked.api_key_id == akid, akid
        own = security.decode_access_token(_token(session.key, akid=akid, permissions={"c9": ["menu.dashboard"]}))
        assert set(own.matrix) == {"c9"}, akid


def test_a_system_token_is_never_read_through_the_lookup(session):
    payload = security.decode_access_token(_marked(session, sys="investigator", permissions={"c9": ["menu.dashboard"]}))
    assert set(payload.matrix) == {"c9"}


def test_a_token_with_no_mark_keeps_its_own_grants(session):
    payload = security.decode_access_token(_token(session.key, permissions={"c9": ["menu.dashboard"]}))
    assert set(payload.matrix) == {"c9"}


# condition 3
def test_a_marked_token_with_no_grants_to_take_is_granted_nothing(session, monkeypatch):
    session.grants = None  # an auth-service that sends none
    payload = security.decode_access_token(_marked(session, permissions={"evil": ["*"]}))
    assert payload.matrix == {} and payload.namespaces == {}
    # the lookup off
    monkeypatch.setattr(security, "AUTH_TOKEN_VERSION_URL", "")
    off = security.decode_access_token(_marked(session, permissions={"evil": ["*"]}))
    assert off.matrix == {}


def test_an_entry_made_for_a_token_with_no_mark_does_not_serve_a_marked_one(session):
    security.decode_access_token(_token(session.key))
    before = session.calls
    payload = security.decode_access_token(_marked(session))
    assert set(payload.matrix) == {"c1", "c2"} and session.calls == before + 1


# condition 4
def test_an_outage_is_bridged_by_the_grants_of_an_answer_read_within_the_stale_window(session, monkeypatch):
    token = _marked(session)
    security.decode_access_token(token)
    monkeypatch.setattr(security, "TOKEN_VERSION_CACHE_SECONDS", 0.0)
    session.error = OSError("auth-service down")
    payload = security.decode_access_token(token)
    assert set(payload.matrix) == {"c1", "c2"}
    # past the stale window the answer no longer stands
    monkeypatch.setattr(security, "TOKEN_VERSION_STALE_SECONDS", -1.0)
    with pytest.raises(HTTPException) as refused:
        security.decode_access_token(token)
    assert refused.value.status_code == 503


@pytest.mark.parametrize("pause", [0.0, 2.0], ids=["the lookup is asked again", "the lookup waits out a pause"])
def test_a_newer_marked_token_is_not_bridged_with_an_older_versions_grants(session, monkeypatch, pause):
    """A permission taken away raised the version: an answer of the older version may hold a wider grant than the newer
    token's person has, so the newer token gets 503 in an outage, the token of the answer's own version is bridged, and an
    older one stays revoked."""
    session.grants = {"matrix": {"c1": ("resource.pod.delete", "resource.*.read")}, "roles": {"c1": "Write"}, "namespaces": {}}
    monkeypatch.setattr(security, "TOKEN_VERSION_FAILURE_PAUSE_SECONDS", pause)
    older = _marked(session)
    assert security.decode_access_token(older).has_permission_for_cluster("resource.pod.delete", "c1")
    monkeypatch.setattr(security, "TOKEN_VERSION_CACHE_SECONDS", 0.0)
    session.error = OSError("auth-service down")
    # the token of the answer's own version is bridged (and starts the pause where there is one)
    assert security.decode_access_token(older).has_permission_for_cluster("resource.pod.delete", "c1")
    with pytest.raises(HTTPException) as newer:
        security.decode_access_token(_marked(session, tv=4))
    assert newer.value.status_code == 503, "WIDENED: a newer token took the older answer's grants"
    with pytest.raises(HTTPException) as behind:
        security.decode_access_token(_marked(session, tv=2))
    assert behind.value.status_code == 401


def test_an_outage_with_no_answer_that_had_grants_refuses_a_marked_token_as_503(session, monkeypatch):
    # the entry is made by a token that needs no grants: it has none to bridge with
    security.decode_access_token(_token(session.key))
    monkeypatch.setattr(security, "TOKEN_VERSION_CACHE_SECONDS", 0.0)
    session.error = OSError("auth-service down")
    with pytest.raises(HTTPException) as refused:
        security.decode_access_token(_marked(session))
    assert refused.value.status_code == 503
    # a token that needs none is bridged as it always was
    assert security.decode_access_token(_token(session.key)).user_id == "u1"
    # nothing cached at all
    security._tv_cache.clear()
    with pytest.raises(HTTPException) as cold:
        security.decode_access_token(_marked(session))
    assert cold.value.status_code == 503
