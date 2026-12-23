#!/usr/bin/env python3
# Helm reads a number of a values file as a float64 and prints one of a million or more as 1e+06, which the services
# do not read as a whole number. This renders the chart once for each whole-number value of values.yaml, set to a
# large number in a values file (--set would give an int64 and hide it) with every part of the chart on, and fails on
# a number printed with an exponent. A template prints such a value with the helper kubeast.quoteNumber (a quoted
# string) or kubeast.number (the rest), which leave an empty value empty where `int64` would print 0.
#   scripts/chart-large-integers.py        needs helm; Python 3.9+, stdlib only. Run from anywhere in the checkout.
import concurrent.futures
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHART = os.path.join(ROOT, "helm", "kubeast")
BIG = 12345678
EXPONENT = re.compile(r"[0-9]e\+[0-9]")

# Every part on, so a value is printed wherever the chart reads it.
ON = {
    "secrets": {"existingSecret": "kubeast-secrets"},
    "auth": {
        "signingKey": {"existingSecret": "kubeast-auth-keys"},
        "accessRequests": {"enabled": True},
        "apiKeys": {"enabled": True},
        "clusterRegisterCodes": {"enabled": True},
        "accessReview": {"enabled": True},
        "dormantAccounts": {"enabled": True},
        "oidc": {"enabled": True, "issuerUrl": "https://idp.example", "clientId": "kubeast", "clientSecret": "x",
                 "redirectUrl": "https://kubeast.example/cb", "teamSync": {"enabled": True, "prefix": "team:"}},
    },
    "metrics": {"enabled": True, "serviceMonitor": {"enabled": True}, "prometheusRule": {"enabled": True}},
    "nodeShell": {"enabled": True},
    "podDebug": {"enabled": True},
    "sessionRecording": {"enabled": True},
    "modules": {"dashboards": {"enabled": True, "temporary": {"enabled": True}, "grafanaCom": {"enabled": True, "egressCIDRs": ["203.0.113.0/24"]},
                               "aiFeedback": {"enabled": True}, "queryPool": {"enabled": True, "autoscaling": {"enabled": True}},
                               "autoscaling": {"enabled": True}}},
    "ai": {"attachments": {"enabled": True}, "providers": {"claudeCode": {"enabled": True}}},
    "streams": {"enabled": True},
    "pdb": {"enabled": True},
    "gateway": {"service": {"type": "NodePort"}},
    "features": {
        "alertInvestigation": {"enabled": True},
        "anomalyRank": {"enabled": True},
        "logFiles": {"enabled": True, "paths": ["/var/log/app/*.log"]},
        "logSearch": {"enabled": True, "url": "http://loki:3100", "clusters": {"self": "self"}},
        "traceStore": {"enabled": True, "url": "http://tempo:3200", "clusters": {"self": "self"}},
        "profileStore": {"enabled": True, "url": "http://pyroscope:4040", "clusters": {"self": "self"}},
        "networkFlows": {"enabled": True, "clusters": {"self": "proxy"}},
        "networkFlowMonitor": {"enabled": True, "region": "us-east-1", "clusters": {"self": "monitor"}},
        "alertStore": {"enabled": True, "url": "http://alertmanager:9093", "clusters": {"self": "self"}},
        "hygiene": {"enabled": True},
    },
}
AUTOSCALED = ["authService", "aiService", "k8sService", "sessionService", "frontend", "toolServer", "gateway"]
# The chart refuses a number this large for these.
BOUNDED = {
    "ai.attachments.imageMaxEdge", "ai.attachments.maxRequestMB", "streams.replicas",
    "modules.dashboards.queryPool.storeTimeoutSeconds", "modules.dashboards.queryPool.logAuditWindowMinutes",
}


def reader():
    spec = importlib.util.spec_from_file_location("values_schema", os.path.join(ROOT, "scripts", "values-schema.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.Reader


def whole_numbers():
    """The paths of values.yaml whose default is a whole number, or that the schema takes one for."""
    with open(os.path.join(CHART, "values.yaml")) as f:
        values = reader()(f.read()).read()
    with open(os.path.join(CHART, "values.schema.json")) as f:
        schema = json.load(f)
    paths = []

    def walk(value, node, path):
        if isinstance(value, dict):
            for key, child in value.items():
                walk(child, node.get("properties", {}).get(key, {}), path + [key])
        elif not node.get("$ref", "").endswith("/number") and (
                type(value) is int or node.get("$ref", "").endswith("/wholeNumber")):
            paths.append(path)

    walk(values, schema, [])
    # empty by default, a number when set
    paths.append(["gateway", "preStopSeconds"])
    return [path for path in paths if ".".join(path) not in BOUNDED]


def merge(into, more):
    for key, value in more.items():
        if isinstance(value, dict):
            merge(into.setdefault(key, {}), value)
        else:
            into[key] = value
    return into


def render(path, work):
    values = merge({}, ON)
    # past the pools' sum, so that a large pool or replica count still renders
    merge(values, {"postgresql": {"maxConnections": 10 ** 15}})
    if path[0] in ("autoscaling",):
        merge(values, {"autoscaling": {name: {"enabled": True} for name in AUTOSCALED}})
    merge(values, {"redis": {"enabled": True}})
    if path[-1] == "replicas":
        # a replica count is written only while nothing autoscales it
        pools = values["modules"]["dashboards"]
        pools["autoscaling"]["enabled"] = False
        pools["queryPool"]["autoscaling"]["enabled"] = False
    if path == ["features", "logSearch", "proxy", "queueSeconds"]:
        values["modules"]["dashboards"]["enabled"] = False  # bounded with the module on
    node = values
    for key in path[:-1]:
        node = node.setdefault(key, {})
    node[path[-1]] = BIG
    if path[-1] == "minReplicas":
        node["maxReplicas"] = BIG
    name = os.path.join(work, ".".join(path) + ".json")
    with open(name, "w") as f:
        json.dump(values, f)
    run = subprocess.run(["helm", "template", "kubeast", CHART, "--namespace", "kubeast", "-f", name],
                         capture_output=True, text=True)
    if run.returncode != 0:
        return ".".join(path), "did not render: " + run.stderr.strip().splitlines()[0]
    lines = sorted({line.strip() for line in run.stdout.splitlines() if EXPONENT.search(line)})
    return ".".join(path), "; ".join(lines)


def main():
    paths = whole_numbers()
    with tempfile.TemporaryDirectory() as work:
        with concurrent.futures.ThreadPoolExecutor(os.cpu_count() or 2) as pool:
            found = [(path, what) for path, what in pool.map(lambda p: render(p, work), paths) if what]
    for path, what in found:
        print(f"{path}: {what[:300]}")
    print(f"{len(paths)} whole-number values rendered at {BIG}, {len(found)} failed")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
