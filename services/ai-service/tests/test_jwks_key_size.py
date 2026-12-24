"""A token signed with an RSA key under 2048 bits is refused, and the key logged once (app/security.py), as the Go
services' JWKS check does (services/pkg/auth)."""
import logging
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException

from app import security

# PyJWT warns when it signs with a key under 2048 bits; the test makes such tokens on purpose.
pytestmark = pytest.mark.filterwarnings("ignore::jwt.warnings.InsecureKeyLengthWarning")

KEYS = {bits: rsa.generate_private_key(public_exponent=65537, key_size=bits) for bits in (1024, 2047, 2048, 3072)}


class _JWKClient:
    """Hands out the public key of the kid the token names, as PyJWKClient does from auth-service's JWKS."""

    def get_signing_key_from_jwt(self, token):
        kid = jwt.get_unverified_header(token)["kid"]
        return type("Key", (), {"key": KEYS[int(kid[1:])].public_key(), "key_id": kid})


def _token(bits):
    now = int(time.time())
    return jwt.encode(
        {"sub": "u", "email": "u@example.com", "role": "Admin", "permissions": {"*": ["*"]}, "tv": 0,
         "iss": security.JWT_ISSUER, "aud": security.JWT_AUDIENCE, "iat": now, "exp": now + 300},
        KEYS[bits], algorithm="RS256", headers={"kid": f"k{bits}"},
    )


@pytest.fixture(autouse=True)
def _keys(monkeypatch):
    monkeypatch.setattr(security, "_jwk_client", _JWKClient())
    monkeypatch.setattr(security, "AUTH_TOKEN_VERSION_URL", "")
    monkeypatch.setattr(security, "_small_keys_logged", set())


def test_a_tokens_role_names_are_read():
    now = int(time.time())
    signed = jwt.encode({"sub": "u", "role": "member", "permissions": {"c1": []}, "roles": {"c1": "team-a"}, "tv": 0,
                         "iss": security.JWT_ISSUER, "aud": security.JWT_AUDIENCE, "iat": now, "exp": now + 300},
                        KEYS[2048], algorithm="RS256", headers={"kid": "k2048"})
    assert security.decode_access_token(signed).roles == {"c1": "team-a"}


@pytest.mark.parametrize("bits", [1024, 2047])
def test_a_token_signed_with_a_key_under_2048_bits_is_refused_and_the_key_logged_once(bits, caplog):
    caplog.set_level(logging.WARNING, logger="app.security")
    for _ in range(2):
        with pytest.raises(HTTPException) as refused:
            security.decode_access_token(_token(bits))
        assert refused.value.status_code == 401 and refused.value.detail == "Invalid token"
    lines = [r.getMessage() for r in caplog.records if "under 2048 bits" in r.getMessage()]
    assert lines == [lines[0]] and f"kid=k{bits} bits={bits}" in lines[0]


@pytest.mark.parametrize("bits", [2048, 3072])
def test_a_token_signed_with_a_key_of_2048_bits_or_more_is_taken(bits, caplog):
    caplog.set_level(logging.WARNING, logger="app.security")
    assert security.decode_access_token(_token(bits)).user_id == "u"
    assert not [r for r in caplog.records if "under 2048 bits" in r.getMessage()]
