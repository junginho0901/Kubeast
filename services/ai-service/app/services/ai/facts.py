"""What the console knows and the model does not, put in words beside a chat question.

The block goes at the end of the question the model reads, never into the system text or the saved message: the system
text, the tools and the earlier messages stay the same from one question to the next, so a provider's prompt cache
still reads them (every system message is joined into one by the Anthropic and Claude Code clients).

The words are fixed English. A name from a registry is written between <<< and >>>, and a name with any character other
than letters, digits and _ . : - is left out. The time zone header is used only when it names a zone this server knows.
No line asks the person to set up or connect a data source.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional
from zoneinfo import ZoneInfo

from app.services.ai import features as feature_gate
from app.services.ai import module_ai_tools, permissions, screen_permissions
from app.services.ai.dashboard_time import known_zone
from app.security import hop_headers
from app.services.http_shared import ScopedClient

log = logging.getLogger(__name__)

HEAD = "[Facts from the console, not written by the user]"

_ZONE_SHAPE = re.compile(r"[A-Za-z][A-Za-z0-9_+\-]*(?:/[A-Za-z0-9_+\-]+){0,2}")
_NOT_A_PLACE = ("browser", "localtime", "posixrules", "Factory")


def zone_of(value: Any) -> str:
    """The zone name a request's header gives, or "" when it is not one this server knows."""
    if not isinstance(value, str) or len(value) > 64 or value in _NOT_A_PLACE or not _ZONE_SHAPE.fullmatch(value):
        return ""
    return value if known_zone(value) else ""


def _time_line(zone: str, now: datetime) -> str:
    info = ZoneInfo(zone) if zone and zone.upper() != "UTC" else timezone.utc
    name = zone if info is not timezone.utc else "UTC"
    local = now.astimezone(info)
    today = local.date()
    starts = [datetime(d.year, d.month, d.day, tzinfo=info).isoformat() for d in (today, today - timedelta(days=1))]
    return (f"- Now is {local.isoformat(timespec='minutes')} ({local.strftime('%A')}), time zone {name}. Today began at "
            f"{starts[0]} and yesterday at {starts[1]}. Write absolute times in this time zone, with their UTC offset.")


_NAME_CHARS = "_.:-"


def _plain(name: Any) -> bool:
    return isinstance(name, str) and 1 < len(name) <= 64 and all(c.isalnum() or c in _NAME_CHARS for c in name)


def render(facts: Dict[str, Any], task: str, now: datetime) -> str:
    """The lines for facts (the request's facts: time_zone, clusters_named). task names the screen asking; the chats
    give the same lines whatever it is."""
    lines = [_time_line(zone_of(facts.get("time_zone")), now)]
    for named in facts.get("clusters_named") or []:
        if not isinstance(named, dict) or not _plain(named.get("name")):
            continue
        whose = "the cluster this chat reads" if named.get("is") == "this" else "another cluster, not the one this chat reads"
        lines.append(f"- <<<{named['name']}>>> in the question is the name of {whose}. Do not use it as a namespace "
                     "unless the person says it is one.")
    return "\n".join(lines)


# signal → the tool that reads it
_SIGNALS = (("metrics", "prometheus_query"), ("logs", "loki_query"), ("traces", "traces_search"),
            ("profiles", "dashboards_profiles"))


def _lacking(token, cluster: str, tool: str) -> List[str]:
    if token is None:
        return []
    asked = [f"ai.tool.{tool}"] if not token.has_permission_for_cluster(f"ai.tool.{tool}", cluster) else []
    module_tool = module_ai_tools.get(tool)
    if module_tool is None:
        return asked + permissions.missing_permissions(token, cluster, tool, {})
    held = (token.has_permission_for_cluster(module_tool.permission, cluster) if module_tool.cluster
            else permissions.holds_anywhere(token, module_tool.permission))
    return asked if held else asked + [module_tool.permission]


def missing_tools(offered: Iterable[str], features: Optional[Dict[str, Any]], token, cluster: str) -> str:
    """One line for each signal whose tool this turn does not offer, with the reason: the cluster does not have it, the
    role lacks a permission, or it could not be checked. "" when nothing is missing."""
    offered = set(offered)
    lines = []
    for signal, tool in _SIGNALS:
        if tool in offered or (signal == "profiles" and module_ai_tools.get(tool) is None):
            continue
        if features is not None and not feature_gate.GATES[tool](features, cluster):
            lines.append(f"- {signal}: this cluster does not have it.")
        elif lacking := _lacking(token, cluster, tool):
            named = " and ".join(" or ".join(f"`{one}`" for one in screen_permissions.any_of(p)) for p in lacking)
            lines.append(f"- {signal}: this user's role in cluster {cluster} does not hold {named}.")
        elif features is None:
            lines.append(f"- {signal}: it could not be checked this time whether the cluster has it. Do not say it has none.")
    if not lines:
        return ""
    return "\n".join(["Not offered in this turn. If the question needs one, give its reason below; do not suggest "
                      "setting up, installing or connecting anything.", *lines])


AUTH_SERVICE_URL = os.getenv("AUTH_SERVICE_URL", "http://auth-service:8004").rstrip("/")
_CLUSTERS_TTL = 60.0
_clusters: Dict[str, tuple[float, List[Dict[str, Any]]]] = {}


def clear_cache() -> None:
    _clusters.clear()


async def fetch_clusters(authorization: str) -> List[Dict[str, Any]]:
    """The clusters the caller holds a grant on (the picker's list), kept a minute; [] when it was not answered."""
    key = hashlib.sha256(authorization.encode()).hexdigest()
    now = time.monotonic()
    hit = _clusters.get(key)
    if hit and hit[0] > now:
        return hit[1]
    try:
        response = await ScopedClient(AUTH_SERVICE_URL, timeout=3.0).get(
            "/api/v1/clusters", params={"accessibleOnly": "true"},
            headers={"Authorization": authorization, **hop_headers(authorization)})
        response.raise_for_status()
        items = [i for i in (response.json() or {}).get("items") or [] if isinstance(i, dict)]
    except Exception as e:  # the chat goes on without the cluster names
        log.warning("cluster names unavailable: %s", type(e).__name__)
        items = []
    if len(_clusters) >= 256:
        _clusters.clear()
    _clusters[key] = (now + _CLUSTERS_TTL, items)
    return items


def clusters_in(message: str, items: List[Dict[str, Any]], current: str) -> List[Dict[str, str]]:
    """The cluster ids and display names that stand as words of their own in message."""
    found: Dict[str, Dict[str, str]] = {}
    for item in items:
        for name in (item.get("id"), item.get("display_name")):
            if not _plain(name) or name.lower() in found:
                continue
            word = rf"(?<![A-Za-z0-9_.:-]){re.escape(name)}(?![A-Za-z0-9_-]|[.:][A-Za-z0-9])"
            if re.search(word, message or "", re.IGNORECASE):
                found[name.lower()] = {"name": name, "is": "this" if item.get("id") == current else "other"}
    return list(found.values())[:5]


async def chat_note(service, message: str, offered: Iterable[str], time_zone: Any) -> str:
    """The block of one chat turn: the time, the cluster names the question holds and the data tools it goes without."""
    cluster = permissions.effective_cluster(service)
    authorization = getattr(service, "_authorization", None)
    named = clusters_in(message, await fetch_clusters(authorization), cluster) if isinstance(authorization, str) and authorization else []
    # what gate_tools has just read (features.fetch_features keeps only an answer): nothing here means it was not answered
    hit = feature_gate._cache.get(getattr(service, "cluster_name", None) or "")
    features = hit[1] if hit and hit[0] > time.monotonic() else None
    words = [HEAD, render({"time_zone": time_zone, "clusters_named": named}, "chat", datetime.now(timezone.utc))]
    if missing := missing_tools(offered, features, getattr(service, "token", None), cluster):
        words.append(missing)
    return "\n".join(words)


def attach(messages: List[Dict[str, Any]], note: str) -> None:
    """Puts note at the end of the last user message the model reads (the question); the saved message is not changed."""
    for i in range(len(messages) - 1, -1, -1):
        message = messages[i]
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, list):
            content = [*content, {"type": "text", "text": "\n\n" + note}]
        else:
            content = f"{content or ''}\n\n{note}"
        messages[i] = {**message, "content": content}
        return
