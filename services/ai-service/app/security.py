import base64
import hmac
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Dict, FrozenSet, Iterable, Mapping, Optional, Tuple

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, HTTPException, Request


AUTH_JWKS_URL = os.getenv("AUTH_JWKS_URL", "http://auth-service:8004/api/v1/auth/jwks.json")
JWT_ISSUER = os.getenv("JWT_ISSUER", "kubeast-auth")
JWT_AUDIENCE = os.getenv("JWT_AUDIENCE", "kubeast")

logger = logging.getLogger(__name__)

_jwk_client = jwt.PyJWKClient(AUTH_JWKS_URL)

# The smallest RSA key a token is checked with, as in services/pkg/auth: auth-service signs only with keys of 2048 bits
# or more (NIST SP 800-57 Part 1). A token a smaller key signed is refused, and the key logged once per kid.
MIN_RSA_KEY_BITS = 2048
_small_keys_logged: set = set()


def _note_small_key(kid: Optional[str], bits: int) -> None:
    if kid in _small_keys_logged:
        return
    _small_keys_logged.add(kid)
    logger.warning("JWKS: an RSA key under %d bits is not used; tokens it signed are refused (jwks_url=%s kid=%s bits=%d)",
                   MIN_RSA_KEY_BITS, AUTH_JWKS_URL, kid, bits)


# Token revocation (same rules as services/pkg/auth token_version.go).
# auth-service bumps a user's token_version to revoke every token issued so
# far; "tv" in a token is the version it was issued with. A sign-out ends one
# sign-in: the same answer lists the auth_time of each of the user's sign-ins
# that was signed out. Both are read from auth-service at most once per
# TOKEN_VERSION_CACHE_SECONDS per user. When auth-service cannot be reached an
# answer fetched within TOKEN_VERSION_STALE_SECONDS still counts; with nothing
# cached the token is refused rather than trusted, with 503 and Retry-After
# (auth-service's 503 says its database could not be read), never as revoked.
# Empty AUTH_TOKEN_VERSION_URL turns the check off.
AUTH_TOKEN_VERSION_URL = os.getenv(
    "AUTH_TOKEN_VERSION_URL", "http://auth-service:8004/api/v1/auth/internal/token-version"
)
TOKEN_VERSION_CACHE_SECONDS = 30.0
TOKEN_VERSION_STALE_SECONDS = 300.0
OAUTH_GRANT_AKID_PREFIX = "oauth:"
SESSION_UNREADABLE_RETRY_AFTER = 5
# A user whose version auth-service could not read is answered from that failure for this long without asking again
# (pkg/auth TokenVersionFailurePause), so an outage does not send each of the user's requests to auth-service.
TOKEN_VERSION_FAILURE_PAUSE_SECONDS = 2.0


class TokenRevokedError(Exception):
    """The token's version is behind the user's current one, or the user is gone."""


# auth-service marks its 404 for a user, key or system token that is gone (pkg/auth SubjectGoneCode). One before 0.7.8
# answered a read of its database that failed with the same 404 unmarked: that is a read that failed, not a verdict.
SUBJECT_GONE_CODE = "subject_gone"


class UnmarkedNotFoundError(Exception):
    """A 404 of the token-version lookup without SUBJECT_GONE_CODE."""


def _says_subject_gone(error: urllib.error.HTTPError) -> bool:
    try:
        body = json.loads(error.read() or b"{}")
    except Exception:
        return False
    return isinstance(body, dict) and body.get("code") == SUBJECT_GONE_CODE


def _fetch_token_version(token: str, user_id: str) -> Tuple[int, FrozenSet[int]]:
    """GET <AUTH_TOKEN_VERSION_URL>/<user_id> as the bearer: the version and the
    signed-out sign-ins (none when an older auth-service leaves the list out).
    The endpoint only answers for the token's own subject, so the token is the
    credential."""
    current, signed_out, _ = _fetch_session(token, user_id)
    return current, signed_out


def _grants_of(body: Mapping) -> Optional[dict]:
    """The "grants" of the answer ({"permissions", "roles", "ns"}) as the matrix, roles and namespaces a token holds
    them; None when the answer has none."""
    grants = body.get("grants")
    if not isinstance(grants, dict):
        return None
    return {
        "matrix": _parse_permission_matrix(grants.get("permissions") or {}) or {},
        "roles": {k: v for k, v in (grants.get("roles") or {}).items() if isinstance(k, str) and isinstance(v, str) and v}
        if isinstance(grants.get("roles"), dict) else {},
        "namespaces": _parse_namespaces(grants.get("ns")),
    }


def _fetch_session(token: str, user_id: str) -> Tuple[int, FrozenSet[int], Optional[dict]]:
    """_fetch_token_version with the answer's grants, which auth-service sends for a token marked "gl" (pkg/auth
    GrantsByLookupClaim) and for no other."""
    req = urllib.request.Request(
        f"{AUTH_TOKEN_VERSION_URL}/{user_id}", headers={"Authorization": f"Bearer {token}"}
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            body = json.load(resp)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403) or (e.code == 404 and _says_subject_gone(e)):
            raise TokenRevokedError(f"auth-service {e.code}") from e
        if e.code == 404:
            raise UnmarkedNotFoundError("auth-service 404 without " + SUBJECT_GONE_CODE) from e
        raise
    return int(body["tv"]), frozenset(int(t) for t in body.get("signed_out") or ()), _grants_of(body)


# user_id[|akid] -> (version, monotonic seconds fetched, signed-out sign-ins, grants of the answer or None)
_tv_cache: Dict[str, tuple] = {}
# user_id[|akid] -> monotonic seconds until which a failed lookup is not made again
_tv_paused: Dict[str, float] = {}
_tv_lock = threading.Lock()


def sign_in_of(payload: Mapping) -> int:
    """The sign-in a token belongs to (pkg/auth TokenPayload.SignIn): "auth_time",
    or "iat" for a token issued before it; 0 for a token an API key was
    exchanged for or a system token."""
    if payload.get("akid") or payload.get("sys"):
        return 0
    for claim in ("auth_time", "iat"):
        value = payload.get(claim)
        if isinstance(value, (int, float)) and value > 0:
            return int(value)
    return 0


GRANTS_BY_LOOKUP_CLAIM = "gl"


def grants_by_lookup(payload: Mapping) -> bool:
    """A token marked "gl": 1 (pkg/auth GrantsByLookup) holds none of its grants: a sign-in token or the token of an API
    key or an OAuth grant. A token of a system principal never is, whatever it says."""
    if payload.get("sys"):
        return False
    value = payload.get(GRANTS_BY_LOOKUP_CLAIM)
    return value is True or (isinstance(value, (int, float)) and not isinstance(value, bool) and value == 1)


def _compare_token_version(claimed: int, current: int, sign_in: int = 0, signed_out: FrozenSet[int] = frozenset()) -> None:
    if claimed != current or (sign_in and sign_in in signed_out):
        raise HTTPException(status_code=401, detail="Token revoked")


def check_token_version(token: str, user_id: str, claimed: int, akid: str = "", sign_in: int = 0, need_grants: bool = False) -> Optional[dict]:
    """Versions only grow, so a token claiming more than the cached version was
    issued after the cache entry (sign-in right after a role change): that
    refreshes the cache instead of waiting for it to expire. A token an API key
    was exchanged for (akid) is cached apart: auth-service answers "revoked" for
    it once the key is deleted or expired, and the user's sign-in token must not
    keep a shared entry fresh for it (pkg/auth checkTokenVersion). sign_in is the
    token's sign-in (sign_in_of): one answer per user serves all of them.

    need_grants is for a token marked "gl" (pkg/auth GrantsByLookupClaim), which holds none of its grants: the answer's
    grants come back ({"matrix", "roles", "namespaces"}), only an answer that carried them serves it (an entry made for
    a token with no mark is read again and cannot bridge an outage), and None means the answer held none. Every other
    token gets None and nothing changes for it."""
    if not AUTH_TOKEN_VERSION_URL:
        return None
    now = time.monotonic()
    key = f"{user_id}|{akid}" if akid else user_id
    with _tv_lock:
        cached = _tv_cache.get(key)
        paused_until = _tv_paused.get(key, 0.0)
    if need_grants and not (cached and len(cached) > 3 and cached[3] is not None):
        cached = None
    grants = cached[3] if cached and len(cached) > 3 else None
    # A token made for an OAuth grant is never answered from the cache: a grant ended by a reused refresh token or by
    # its person stops its access token at the next request (one lookup per request of such a token).
    if cached and not akid.startswith(OAUTH_GRANT_AKID_PREFIX) and now - cached[1] < TOKEN_VERSION_CACHE_SECONDS and claimed <= cached[0]:
        _compare_token_version(claimed, cached[0], sign_in, cached[2])
        return grants
    # A token made for an OAuth grant is not bridged over an outage: with no answer from auth-service it is refused (503).
    bridgeable = None if akid.startswith(OAUTH_GRANT_AKID_PREFIX) else cached
    if now < paused_until:
        # auth-service could not read this user's version a moment ago: answered as that failure, not asked again yet.
        return _outage_grants(claimed, sign_in, bridgeable, now, need_grants)
    try:
        if need_grants:
            current, signed_out, fresh = _fetch_session(token, user_id)
        else:
            (current, signed_out), fresh = _fetch_token_version(token, user_id), None
    except TokenRevokedError:
        with _tv_lock:
            _tv_cache.pop(key, None)
            _tv_paused.pop(key, None)
        raise HTTPException(status_code=401, detail="Token revoked")
    except UnmarkedNotFoundError:
        # Neither a verdict nor bridged: an auth-service before 0.7.8 answers a user that is gone and a read that failed
        # alike, so the token is refused as unreadable, not passed on the version read before.
        _outage_verdict(claimed, sign_in, None, now)
        return None
    except Exception:
        _pause_after_failure(key)
        return _outage_grants(claimed, sign_in, bridgeable, now, need_grants)
    with _tv_lock:
        # an entry past the stale window can bridge nothing, and a token of an OAuth grant is never answered from one
        # or bridged by one: neither is kept, so the cache holds the people and keys connected lately
        for k in [k for k, e in _tv_cache.items() if now - e[1] >= TOKEN_VERSION_STALE_SECONDS]:
            del _tv_cache[k]
        if not akid.startswith(OAUTH_GRANT_AKID_PREFIX):
            _tv_cache[key] = (current, now, signed_out, fresh)
        _tv_paused.pop(key, None)
    _compare_token_version(claimed, current, sign_in, signed_out)
    return fresh


def _outage_grants(claimed: int, sign_in: int, cached: Optional[tuple], now: float, need_grants: bool) -> Optional[dict]:
    """_outage_verdict for a token that may hold none of its grants, and the grants it is then bridged with. Such a
    token is bridged only by an answer of its own version: a newer token can carry a narrower grant than an older answer
    in the cache (a permission taken away raised the version), and would otherwise take the older one's; it is refused
    as unreadable (503) as with no answer at all, where a token behind the version stays revoked."""
    _outage_verdict(claimed, sign_in, cached, now)
    if need_grants and cached and claimed != cached[0]:
        _outage_verdict(claimed, sign_in, None, now)
    return cached[3] if cached and len(cached) > 3 else None


def _outage_verdict(claimed: int, sign_in: int, cached: Optional[Tuple[int, float, FrozenSet[int]]], now: float) -> None:
    """A token whose version auth-service could not read. The signature proves auth-service issued it at version
    `claimed`, so with a version read within the stale window anything not older passes; an older one was revoked
    before the outage, and a sign-in seen signed out stays so. With none it is refused, not taken on trust, with 503 to
    be asked again, since a 401 signs the console out (services/pkg/auth RefuseSessionUnreadable)."""
    if cached and now - cached[1] < TOKEN_VERSION_STALE_SECONDS:
        if claimed < cached[0] or (sign_in and sign_in in cached[2]):
            raise HTTPException(status_code=401, detail="Token revoked")
        return
    raise HTTPException(
        status_code=503,
        detail="Session could not be checked; try again",
        headers={"Retry-After": str(SESSION_UNREADABLE_RETRY_AFTER)},
    )


def _pause_after_failure(key: str) -> None:
    """No lookup for key for TOKEN_VERSION_FAILURE_PAUSE_SECONDS, the ended pauses let go. A revocation is not held
    back: none can be read while the lookup fails, and the first lookup after the pause reads it."""
    if TOKEN_VERSION_FAILURE_PAUSE_SECONDS <= 0:
        return
    now = time.monotonic()
    with _tv_lock:
        for k in [k for k, until in _tv_paused.items() if until <= now]:
            del _tv_paused[k]
        _tv_paused[key] = now + TOKEN_VERSION_FAILURE_PAUSE_SECONDS

# Cluster id the services fall back to when a request names none (mirrors
# k8s-service ClusterMiddleware / tool-server resolveClusterKubeconfig).
DEFAULT_CLUSTER = "default"


def _perm_matches(pattern: str, perm: str) -> bool:
    """Segment-wise match, same rules as pkg/auth permMatches (Go) and the
    frontend: "*" grants everything, a "*" segment matches one segment
    ("resource.*.read" → "resource.pod.read"), a trailing "*" matches the rest
    ("ai.tool.*" → "ai.tool.k8s_scale")."""
    if pattern == "*" or pattern == perm:
        return True
    ps, qs = pattern.split("."), perm.split(".")
    for i, seg in enumerate(ps):
        if seg == "*" and i == len(ps) - 1:
            return len(qs) >= len(ps)
        if i >= len(qs) or (seg != "*" and seg != qs[i]):
            return False
    return len(ps) == len(qs)


def _match_any(perms: Iterable[str], perm: str) -> bool:
    return any(_perm_matches(p, perm) for p in perms)


@dataclass(frozen=True)
class TokenPayload:
    """Validated JWT claims.

    `matrix` is the per-cluster permission matrix from the token
    ({"*": [global admin perms], "<cluster id>": [perms in that cluster]}).
    `permissions` is the global ("*") entry only — kept as a tuple so admin
    checks and older call sites keep working. Cluster-scoped checks go through
    has_permission_for_cluster; there is no cross-cluster union.
    """

    user_id: str
    role: str
    email: str = ""
    permissions: tuple = ()
    matrix: Mapping[str, tuple] = field(default_factory=dict)
    # Set when the token came from an API key exchange (the "akid" claim); the
    # audit row then names the key the automation used.
    api_key_id: str = ""
    # The "ns" claim: cluster id → namespaces the grant there is limited to. A
    # cluster with no entry is unrestricted.
    namespaces: Mapping[str, tuple] = field(default_factory=dict)
    # The "roles" claim: cluster id → the role's name there, which the cluster requests' role group is made of.
    roles: Mapping[str, str] = field(default_factory=dict)

    def has_permission(self, perm: str) -> bool:
        """Global check: the all-cluster ("*") entry only."""
        return _match_any(self.permissions, perm)

    def has_permission_for_cluster(self, perm: str, cluster_id: Optional[str]) -> bool:
        """perm granted in cluster_id (or globally). Empty cluster_id = DEFAULT_CLUSTER."""
        if self.has_permission(perm):
            return True
        cid = cluster_id or DEFAULT_CLUSTER
        if cid == "*":
            return False
        return _match_any(self.matrix.get(cid, ()), perm)

    def allowed_in(self, cluster_id: Optional[str], namespace: Optional[str]) -> bool:
        """The grant on cluster_id reaches namespace: always when unscoped, else
        only a listed namespace — a missing namespace is refused for a scoped grant."""
        scope = self.namespaces.get(cluster_id or DEFAULT_CLUSTER, ())
        if not scope:
            return True
        return bool(namespace) and namespace in scope

    def has_permission_in(self, perm: str, cluster_id: Optional[str], namespace: Optional[str]) -> bool:
        return self.has_permission_for_cluster(perm, cluster_id) and self.allowed_in(cluster_id, namespace)


def _parse_permission_matrix(raw) -> Optional[dict]:
    """Parse the JWT permissions claim into {cluster_id: (perms...)}.

    Only the per-cluster map form is accepted (auth-service issues nothing
    else since step 06). A flat list, a missing claim or any other shape returns
    None so the caller rejects the token — the same rule the Go services apply.
    A value that is another cluster's id takes that cluster's list (auth-service
    writes each distinct list once — pkg/auth CompactPermissions); a reference
    to a reference or to a missing cluster is dropped.
    """
    if not isinstance(raw, dict):
        return None
    out: dict = {}
    for cid, perms in raw.items():
        if isinstance(cid, str) and isinstance(perms, list):
            out[cid] = tuple(p for p in perms if isinstance(p, str))
    for cid, ref in raw.items():
        if isinstance(cid, str) and isinstance(ref, str) and isinstance(raw.get(ref), list):
            out[cid] = out[ref]
    return out


def _parse_namespaces(raw) -> dict:
    """Parse the "ns" claim into {cluster_id: (namespaces...)}; anything malformed is ignored."""
    if not isinstance(raw, dict):
        return {}
    out: dict = {}
    for cid, names in raw.items():
        if isinstance(cid, str) and isinstance(names, list):
            kept = tuple(n for n in names if isinstance(n, str) and n)
            if kept:
                out[cid] = kept
    return out


# Go's strings.TrimSpace, which the Go services trim a token's role with (pkg/auth): str.strip() also takes
# U+001C..U+001F, so a custom role "Admin\x1f" would read as the built-in Admin here.
GO_SPACE = "\t\n\v\f\r \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"


def decode_access_token(token: str) -> TokenPayload:
    try:
        signing = _jwk_client.get_signing_key_from_jwt(token)
        signing_key = signing.key
        if isinstance(signing_key, rsa.RSAPublicKey) and signing_key.key_size < MIN_RSA_KEY_BITS:
            _note_small_key(getattr(signing, "key_id", None), signing_key.key_size)
            raise HTTPException(status_code=401, detail="Invalid token")
        payload = jwt.decode(
            token,
            signing_key,
            algorithms=["RS256"],
            issuer=JWT_ISSUER,
            audience=JWT_AUDIENCE,
        )
        user_id = str(payload.get("sub") or "").strip()
        # the account level's name as stored: a built-in is known by its exact name
        role = str(payload.get("role") or "").strip(GO_SPACE)
        email = str(payload.get("email") or "").strip()
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid token")
        matrix = _parse_permission_matrix(payload.get("permissions"))
        if matrix is None:
            raise HTTPException(status_code=401, detail="Invalid token: permissions claim must be a per-cluster map")
        namespaces = _parse_namespaces(payload.get("ns"))
        roles = {k: v for k, v in payload["roles"].items() if isinstance(v, str)} if isinstance(payload.get("roles"), dict) else {}
        by_lookup = grants_by_lookup(payload)
        if by_lookup:
            # the token holds none of its grants: only what the lookup answers counts, none of it joined with the token's
            matrix, namespaces, roles = {}, {}, {}
        grants = check_token_version(token, user_id, int(payload.get("tv") or 0), str(payload.get("akid") or ""), sign_in_of(payload), by_lookup)
        if by_lookup and grants is not None:
            matrix, namespaces, roles = grants["matrix"], grants["namespaces"], grants["roles"]
        return TokenPayload(
            user_id=user_id,
            role=role or "read",
            email=email,
            permissions=matrix.get("*", ()),
            matrix=matrix,
            api_key_id=str(payload.get("akid") or "").strip(),
            namespaces=namespaces,
            roles=roles,
        )
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid token")


AUTH_COOKIE_NAME = os.getenv("AUTH_COOKIE_NAME") or "kubeast.token"
HOST_COOKIE_PREFIX = "__Host-"
SECURE_COOKIE_PREFIX = "__Secure-"
# The JWT header field that says where a token may travel, and its values (services/pkg/auth session_cookie.go).
TOKEN_USE_HEADER = "Kubeast-Token-Use"
CSRF_HEADER = "x-requested-with"
CSRF_HEADER_VALUE = "XMLHttpRequest"
_SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# The start of the JWT header of a token made for an OAuth grant; such a token travels in the Authorization header only.
OAUTH_TOKEN_MARKER = "eyJLdWJlYXN0LVRva2VuLVVzZSI6Im9hdXRoIiwiYWxn"
INTERNAL_TOKEN_HEADER = "X-Internal-Token"


def is_oauth_marked(value: str) -> bool:
    return OAUTH_TOKEN_MARKER in (value or "")


def hop_headers(authorization: str) -> Dict[str, str]:
    """The header a call to another service adds when it forwards a token made for an OAuth grant: the services' internal
    token, which a service asks for with such a token. Any other credential goes out with no header added."""
    if not is_oauth_marked(authorization):
        return {}
    token = os.getenv("INTERNAL_API_TOKEN", "").strip()
    return {INTERNAL_TOKEN_HEADER: token} if token else {}


def marked_token_hop_allowed(request: Request) -> bool:
    """True when the request carries the services' internal token, compared in constant time; an unset secret allows none."""
    want = os.getenv("INTERNAL_API_TOKEN", "").strip()
    got = request.headers.get(INTERNAL_TOKEN_HEADER, "").strip()
    return bool(want) and bool(got) and hmac.compare_digest(got.encode(), want.encode())


def _cookie_values(request: Request, name: str) -> list:
    """The values of every cookie called exactly name, in order, over all Cookie headers, split as the Go services split
    them (net/http). request.cookies is not used: it trims any whitespace character off a name and keeps the last of a
    repeated one."""
    values = []
    for header in request.headers.getlist("cookie"):
        for part in header.split(";"):
            key, _, value = part.strip(" \t\r\n").partition("=")
            if key.strip(" \t\r\n") != name:
                continue
            if len(value) > 1 and value[0] == value[-1] == '"':
                value = value[1:-1]
            if all(" " <= c < "\x7f" and c not in '";\\' for c in value):
                values.append(value)
    return values


def _token_use(token: str) -> str:
    """TOKEN_USE_HEADER of a token's header, unverified; "" when there is none or the header cannot be read."""
    segment = token.partition(".")[0]
    try:
        header = json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))
        return str(header.get(TOKEN_USE_HEADER, ""))
    except (ValueError, AttributeError):
        return ""


def session_cookie_token(request: Request) -> str:
    """The token of the request's session cookie, "" when it carries none; 401 for one that must not sign it in. The
    rules are SessionCookieToken's in services/pkg/auth: a __Host- cookie alone when one came, else the first of the plain
    name; two __Host- cookies, a token for the Authorization header only, and a Secure-cookie install's token under the
    plain name are refused."""
    refused = HTTPException(status_code=401, detail="Invalid token")
    current, plain = AUTH_COOKIE_NAME, ""
    if not current.startswith((HOST_COOKIE_PREFIX, SECURE_COOKIE_PREFIX)):
        current, plain = HOST_COOKIE_PREFIX + AUTH_COOKIE_NAME, AUTH_COOKIE_NAME
    values = _cookie_values(request, current)
    if len(values) > 1 and current.startswith(HOST_COOKIE_PREFIX):
        raise refused
    under_plain = False
    if not values and plain:
        values, under_plain = _cookie_values(request, plain), True
    token = values[0] if values else ""
    if not token:
        return ""
    if " " in token or is_oauth_marked(token):
        raise refused
    use = _token_use(token)
    if use in ("oauth", "header-only") or (use == "host-cookie" and under_plain):
        raise refused
    return token


def bearer_or_cookie(request: Request) -> str:
    """The caller's credential as a "Bearer <token>" string.

    API clients send the Authorization header. The browser holds the token only
    as the HttpOnly session cookie; a cookie-authenticated request that can
    change state must also carry X-Requested-With (CSRF — a cross-site page
    cannot add that header without a CORS preflight). Bearer calls are exempt.
    """
    authorization = request.headers.get("authorization")
    if authorization:
        if is_oauth_marked(authorization) and not marked_token_hop_allowed(request):
            raise HTTPException(status_code=401, detail="Invalid token")
        return authorization
    token = session_cookie_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Missing Authorization header")
    if request.method.upper() not in _SAFE_METHODS and request.headers.get(CSRF_HEADER) != CSRF_HEADER_VALUE:
        raise HTTPException(status_code=403, detail="Missing X-Requested-With header")
    return f"Bearer {token}"


async def require_auth(authorization: Optional[str] = Depends(bearer_or_cookie)) -> TokenPayload:
    if not authorization:
        raise HTTPException(status_code=401, detail="Missing Authorization header")

    parts = authorization.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(status_code=401, detail="Invalid Authorization header")

    token = parts[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Invalid Authorization header")

    payload = decode_access_token(token)
    # A pending account (registered, no role granted yet) holds a session only
    # to see its own state; it must not reach the AI endpoints (L15 — same
    # rule as the Go services' shared middleware).
    if payload.role == "Pending":
        raise HTTPException(status_code=403, detail="Account pending approval")
    return payload


async def require_admin(payload: TokenPayload = Depends(require_auth)) -> TokenPayload:
    """Admin gate for model-config administration (admin.ai_models.*). A role's
    name decides nothing: it is free text, and a key's token keeps it while
    carrying no global permissions."""
    if not payload.has_permission("admin.ai_models.*"):
        raise HTTPException(status_code=403, detail="Permission denied")
    return payload
