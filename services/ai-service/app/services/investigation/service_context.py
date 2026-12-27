"""What the alerted workload's author declared about its service (SERVICE_KNOWLEDGE_ENABLED, chart
serviceKnowledge.enabled, off by default), read once beside an investigation from k8s-service as the investigator and
kept on the row for the report window. It is the author's text: the model, the checks and the verdict never see it."""
from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Optional

from app.database import utcnow
from app.services import switch
from app.services.investigation import evidence, verdict
from app.services.k8s_client import K8sServiceClient
from app.services.redact import Options, redact_text

log = logging.getLogger("kubeast.ai")

READ_SECONDS = 5
# k8s-service answers a few kilobytes: at most 20 SLOs beside the four fields kept here
ANSWER_BYTES = 64 * 1024
# The label an alert names its object by, most particular first. `job` is the scrape job and `workload` says no kind.
TARGET_LABELS = (("deployment", "deployments"), ("statefulset", "statefulsets"), ("daemonset", "daemonsets"),
                 ("replicaset", "replicasets"), ("cronjob", "cronjobs"), ("job_name", "jobs"), ("exported_pod", "pods"),
                 ("pod", "pods"))
# the fields kept, each with the most characters k8s-service takes for it
FIELDS = {"owner": 63, "tier": 1, "lifecycle": 12, "runbook": 500}
# k8s-service's service_context.go holds the same rule; both are tested with runbook_query_cases.json
QUERY_NAME = re.compile(r"[?&#;]([^?&#;=]+)=[^&#;]")
ESCAPED = re.compile(r"%([0-9A-Fa-f]{2})")
CREDENTIAL_NAME = re.compile(r"^(key|auth|authkey|sig|pass|passwd|password|pwd|jwt)$|"
                             r"(token|secret|password|apikey|accesskey|privatekey|signature|credential|credentials|authorization)$")


def credential_query(address: str) -> bool:
    """Whether the address gives a value to a query or fragment name that reads as a credential's."""
    for name in QUERY_NAME.findall(address):
        name = ESCAPED.sub(lambda m: chr(int(m[1], 16)), name).lower()
        if CREDENTIAL_NAME.search(re.sub(r"[-_.]", "", name)):
            return True
    return False


def target_of(labels: Any) -> Optional[tuple[str, str]]:
    """The resource type and name the alert's labels give, or None. A collector's own pod is not what the alert is about."""
    given = labels if isinstance(labels, dict) else {}
    if given.get("exported_namespace"):  # the plain pod is then the scraped target's (verdict.alert_of)
        given = {k: v for k, v in given.items() if k != "pod"}
    attached = any(given.get(k) for k in verdict.ATTACHED_LABELS)
    for label, resource_type in TARGET_LABELS:
        if attached and label in ("exported_pod", "pod"):  # the alert is about that object, not the pod beside it
            return None
        name = given.get(label)
        name = name.strip() if isinstance(name, str) else ""
        if not name or len(name) > 253:
            continue
        if label in verdict.SCRAPE_LABELS and any(evidence._names(name, c) for c in verdict.COLLECTORS):
            continue
        return resource_type, name
    return None


def kept(answer: Any) -> Optional[dict[str, Any]]:
    """What the row keeps of k8s-service's answer, or None when nothing is declared. The SLOs are not kept, a field of a
    wrong shape is named without its text, and no value that reads as a credential is stored."""
    if not isinstance(answer, dict) or answer.get("found") is not True or not isinstance(answer.get("target"), dict):
        return None
    refused = answer.get("invalid") if isinstance(answer.get("invalid"), list) else []
    invalid = [f for f in FIELDS if f in refused]
    out: dict[str, Any] = {}
    for field, most in FIELDS.items():
        found = answer.get(field)
        if not isinstance(found, dict):
            continue
        value, source = found.get("value"), found.get("source")
        if not isinstance(value, str) or not 0 < len(value) <= most or source not in ("annotation", "label"):
            continue
        if redact_text(value, Options())[1].count or (field == "runbook" and credential_query(value)):
            invalid.append(field)
            continue
        out[field] = {"value": value, "source": source}
    if not out and not invalid:
        return None
    if invalid:
        out["invalid"] = invalid
    target = {k: str(answer["target"].get(k) or "")[:253] for k in ("resource_type", "namespace", "name")}
    return {"target": target, **out, "read_at": utcnow().isoformat() + "Z"}


async def _read(cluster: str, namespace: str, target: tuple[str, str], token: str) -> Optional[dict[str, Any]]:
    """One GET, within READ_SECONDS; anything else than an answer with something declared is None and the run goes on."""
    try:
        client = K8sServiceClient(authorization=f"Bearer {token}", cluster_name=cluster).client
        params = {"resource_type": target[0], "resource_name": target[1], "namespace": namespace,
                  "slo": "false"}  # the SLOs are not kept
        response = await asyncio.wait_for(client.get("/service-context", params=params), timeout=READ_SECONDS)
        # the object is gone (a replaced pod) or not the investigator's to read
        if response.status_code in (403, 404):
            return None
        response.raise_for_status()
        if len(response.content) > ANSWER_BYTES:
            return None
        return kept(response.json())
    except Exception as e:  # never the run's failure
        log.warning("service context not read for an investigation on cluster %s: %s", cluster, type(e).__name__)
        return None


def start(row, token: str, *, incident: bool) -> Optional[asyncio.Task]:
    """The read as a task, or None where there is nothing to ask: the switch off, an incident's investigation (several
    alerts), no namespace on the row (no label's namespace is taken instead), an exported_namespace that names another one
    (the row's is then the collector's, and so would the object be) or no object in the labels."""
    if not switch.env_on("SERVICE_KNOWLEDGE_ENABLED") or incident or not row.namespace:
        return None
    exported = row.labels.get("exported_namespace") if isinstance(row.labels, dict) else None
    if exported and exported != row.namespace:
        return None
    target = target_of(row.labels)
    if not exported and isinstance(row.labels, dict) and row.labels.get("exported_pod"):
        return None  # moved with no namespace beside it: the object's cannot be told (verdict.alert_of)
    if target is None:
        return None
    return asyncio.create_task(_read(row.cluster, row.namespace, target, token))
