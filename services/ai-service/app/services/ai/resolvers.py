# ai_service.py 의 검색/해소 함수 모음. self.k8s_service / self._helper_*
# 의존이라 service 첫 인자 패턴으로 추출.
#
# Phase 4.5.3.
#
# 함수:
# - _normalize_for_search / _query_tokens / _all_tokens_in_text / _extract_items_from_payload
#   / _query_in_mapping — 검색용 helper
# - _find_resource_matches — generic 매칭
# - _locate_resource_for_yaml — YAML 조회용 리소스 위치 결정
# - _find_pods / _find_services — 종류별 검색 (_find_pods 는 k8s-service /pods/page 로)
# - _resolve_single — 후보 중 1개 선택
# - _pick_log_container — pod 의 container 중 logs 대상 결정

import re
import sys
from typing import Dict, List, Optional


async def _pick_log_container(
    service,
    namespace: str,
    pod_name: str,
    explicit_container: Optional[str] = None,
) -> (Optional[str], Optional[List[str]]):
    """로그 조회용 컨테이너 자동 선택

    Returns:
        (chosen_container_name, all_container_names_if_ambiguous)
    """
    # 사용자가 명시적으로 container를 지정한 경우 그대로 사용
    if explicit_container:
        return explicit_container, None

    try:
        # get_pods API를 사용해 대상 파드를 찾고 컨테이너 목록을 가져옴
        pods = await service.k8s_service.get_pods(namespace)
        target_pod = next(
            (p for p in pods if p.get("name") == pod_name),
            None,
        )
        if not target_pod:
            print(
                f"[DEBUG] _pick_log_container: pod {namespace}/{pod_name} not found in get_pods() result"
            )
            return None, None

        containers = target_pod.get("containers") or []
        names = [c.get("name") for c in containers if c.get("name")]

        if not names:
            return None, None

        # 컨테이너가 하나뿐이면 그대로 사용
        if len(names) == 1:
            return names[0], None

        # 사이드카로 자주 쓰이는 컨테이너 이름/패턴은 우선 제외
        sidecar_exact = {"istio-proxy", "istio-init", "linkerd-proxy"}
        sidecar_prefixes = ("istio-", "linkerd-", "vault-", "kube-rbac-proxy")

        candidates = [
            n
            for n in names
            if n not in sidecar_exact
            and not any(n.startswith(pfx) for pfx in sidecar_prefixes)
        ]

        if len(candidates) == 1:
            return candidates[0], None

        # 여전히 여러 개면 모호하므로 호출자에게 전체 목록을 넘겨줌
        return None, names
    except Exception as e:
        print(
            f"[DEBUG] Failed to auto-select log container for {namespace}/{pod_name}: {e}"
        )
        return None, None

def _coerce_limit(service, value: object, default: int = 20, max_value: int = 200) -> int:
    try:
        v = int(value)  # type: ignore[arg-type]
    except Exception:
        v = default
    if v <= 0:
        v = default
    if v > max_value:
        v = max_value
    return v

def _normalize_for_search(service, text: str) -> str:
    # Treat non-alphanumerics as separators (e.g., "alarm broker" matches "service-alarm-broker").
    return re.sub(r"[^a-z0-9]+", " ", str(text).lower()).strip()

def _query_tokens(service, query: str) -> List[str]:
    normalized = _normalize_for_search(service, query)
    return [t for t in normalized.split() if t]

def _all_tokens_in_text(service, query: str, text: str) -> bool:
    tokens = _query_tokens(service, query)
    if not tokens:
        return False
    hay = _normalize_for_search(service, text)
    return all(t in hay for t in tokens)

def _extract_items_from_payload(service, payload: object) -> List[Dict]:
    if isinstance(payload, dict):
        data = payload.get("data") if "data" in payload else payload
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            return list(data.get("items") or [])
    return []

async def _find_resource_matches(
    service,
    resource_type: str,
    query: str,
    namespace: Optional[str] = None,
    limit: int = 50,
) -> List[Dict]:
    payload = await service.k8s_service.get_resources(
        resource_type=resource_type,
        namespace=namespace if isinstance(namespace, str) else None,
        all_namespaces=namespace is None,
        output="json",
    )
    items = _extract_items_from_payload(service, payload)

    matches: List[Dict] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        meta = item.get("metadata", {}) if isinstance(item, dict) else {}
        name = str(meta.get("name", ""))
        if not name:
            continue
        if not _all_tokens_in_text(service, query, name):
            continue
        matches.append(
            {
                "name": name,
                "namespace": str(meta.get("namespace", "")),
                "kind": str(item.get("kind", "")),
                "resource_type": resource_type,
            }
        )
        if len(matches) >= limit:
            break
    return matches

async def _locate_resource_for_yaml(
    service,
    resource_name: str,
    namespace: Optional[str],
    preferred_type: Optional[str],
) -> Dict:
    search_types = [
        "deployments",
        "statefulsets",
        "daemonsets",
        "pods",
        "services",
        "ingresses",
        "jobs",
        "cronjobs",
    ]
    preferred = str(preferred_type or "").strip()
    if preferred:
        search_types = [preferred]

    # Only an object of exactly this name is read: one whose name merely holds it is another object.
    similar: List[str] = []
    unread: List[str] = []
    why = ""
    for rtype in search_types:
        try:
            matches = await _find_resource_matches(service, rtype, resource_name, namespace=namespace, limit=sys.maxsize)
        except Exception as e:
            unread.append(rtype)
            why = why or str(e)[:200]
            continue
        exact = [m for m in matches if m["name"] == resource_name]
        if not exact:
            similar += [f"{rtype} {m.get('namespace', '')}/{m['name']}" for m in matches]
            continue
        chosen = await _resolve_single(service, rtype, resource_name, exact)
        return {
            "resource_type": rtype,
            "resource_name": resource_name,
            "namespace": chosen.get("namespace") or namespace,
        }

    if preferred:  # tool-server answers that there is none
        return {"resource_type": preferred, "resource_name": resource_name, "namespace": namespace}
    hint = f" Similar names, not this object: {'; '.join(similar[:10])}." if similar else ""
    if unread:  # what was not listed may hold it
        read = [t for t in search_types if t not in unread]
        found = f"No {', '.join(read)} is named '{resource_name}'. " if read else ""
        raise Exception(f"Could not tell whether '{resource_name}' exists: {', '.join(unread)} could not be listed ({why}). "
                        f"{found}{hint.strip()} Provide the namespace and resource type.")
    raise Exception(f"No resource is named '{resource_name}'.{hint} Provide the exact name, namespace and resource type.")

def _query_in_mapping(service, query: str, mapping: object) -> bool:
    if not isinstance(mapping, dict):
        return False
    for k, v in mapping.items():
        if _all_tokens_in_text(service, query, f"{k} {v}"):
            return True
    return False

class _PodMatches(list):
    """The pods a search found, best first, with how many matched in all (the page holds `limit`)."""

    total = 0


class _ServiceMatches(list):
    """The services a search found; `unsearched` says how far it looked when it stopped before the last namespace."""

    unsearched = ""


async def _find_pods(service, query_raw: str, namespace: Optional[str] = None, limit: int = 20) -> List[Dict]:
    """Pods whose name, or one label's key and value, holds every word of the query — running and ready first,
    then fewer restarts. k8s-service searches its pod rows with the same rule (/pods/page match=tokens), so a
    large cluster's pods are not listed here; tests/test_find_pods_cases.py holds the two rules equal."""
    query = query_raw.strip()
    if not query or not _query_tokens(service, query):
        return []
    ns = namespace.strip() if isinstance(namespace, str) and namespace.strip() else None
    page = await service.k8s_service.get_pod_page(q=query, match="tokens", sort="find", namespace=ns, limit=limit)
    matches = _PodMatches(page.get("items") or [])
    matches.total = int(page.get("total") or len(matches))
    return matches

async def _find_services(service, query_raw: str, namespace: Optional[str] = None, limit: int = 20) -> List[Dict]:
    query = query_raw.strip()
    if not query:
        return []
    unsearched = ""

    if namespace and namespace.strip():
        services = await service.k8s_service.get_services(namespace.strip())
        svc_dicts = [s if isinstance(s, dict) else getattr(s, "model_dump", lambda: s)() for s in services]  # type: ignore[misc]
    else:
        namespaces = await service.k8s_service.get_namespaces()
        svc_dicts = []
        for read, ns in enumerate(namespaces, 1):
            ns_name = ns.get("name") if isinstance(ns, dict) else getattr(ns, "name", None)
            if not ns_name:
                continue
            svcs = await service.k8s_service.get_services(str(ns_name))
            for s in svcs:
                if isinstance(s, dict):
                    svc_dicts.append(s)
                else:
                    try:
                        svc_dicts.append(s.model_dump())  # type: ignore[attr-defined]
                    except Exception:
                        svc_dicts.append(dict(s))  # type: ignore[arg-type]
            if len(svc_dicts) >= limit * 5:
                # safety guard to avoid very large collections in huge clusters
                if read < len(namespaces):
                    unsearched = (f"Only {read} of {len(namespaces)} namespaces ({len(svc_dicts)} services) were searched; "
                                  "give the namespace to search the rest.")
                break

    def _matches(s: Dict) -> bool:
        if _all_tokens_in_text(service, query, str(s.get("name", ""))):
            return True
        return _query_in_mapping(service, query, s.get("selector") or {})

    matches = [s for s in svc_dicts if isinstance(s, dict) and _matches(s)]
    matches.sort(key=lambda s: (str(s.get("namespace", "")), str(s.get("name", ""))))
    found = _ServiceMatches(matches[:limit])
    found.unsearched = unsearched
    return found

async def _resolve_single(service, kind: str, query: str, matches: List[Dict]) -> Dict:
    # a page of matches may hold fewer than matched (_PodMatches.total), and a search cut short (unsearched) may have
    # left another one in a namespace it did not read
    unsearched = getattr(matches, "unsearched", "")
    if len(matches) == 1 and getattr(matches, "total", 1) <= 1 and not unsearched:
        return matches[0]
    if not matches:
        if unsearched:
            raise Exception(f"No {kind} matched query '{query}' so far. {unsearched}")
        raise Exception(f"No {kind} matched query '{query}'. Try a more specific name.")

    preview = []
    for m in matches[:10]:
        ns = m.get("namespace", "")
        name = m.get("name", "")
        status = m.get("status", m.get("type", ""))
        ready = m.get("ready", "")
        extra = f" status={status}" if status else ""
        if ready:
            extra += f" ready={ready}"
        preview.append(f"{ns}/{name}{extra}".strip())

    total = max(getattr(matches, "total", 0), len(matches))
    shown = f" ({total} in all, the first {len(preview)} here)" if total > len(preview) else ""
    found = f"One match so far for query '{query}'" if unsearched and total == 1 else f"Multiple {kind} matched query '{query}'{shown}"
    raise Exception(
        f"{found}. Please specify namespace or choose one: "
        + "; ".join(preview)
        + (f". {unsearched}" if unsearched else "")
    )
