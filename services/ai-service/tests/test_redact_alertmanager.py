"""The Alertmanager configuration rule of app/services/redact.py (Go twin: services/pkg/redact/alertmanager.go).

The text shapes are in fixtures/redact_shape_cases.json, which the Go tests read too; this file holds the paths a text
reaches the rule by in Python: an object's string value (a ConfigMap's `data`) and the counts.
"""
import copy
import json

from app.services import redact

CONFIG = (
    "receivers:\n"
    "- name: team-a\n"
    "  webhook_configs:\n"
    "  - url: http://a.example.invalid/path-w1\n"
    "    send_resolved: true\n"
    "  slack_configs: [{api_url: http://a.example.invalid/path-s1, channel: '#ops'}]\n"
    "- name: team-b\n"
    "  pagerduty_configs:\n"
    "  - routing_key: rk-p1\n"
    "  - url: >-\n"
    "      http://a.example.invalid/\n"
    "      path-p2\n"
)


def test_a_configmap_value_in_an_object_is_masked_and_keeps_its_keys():
    obj = {"kind": "ConfigMap", "metadata": {"name": "am"}, "data": {"alertmanager.yml": CONFIG, "other": "plain"}}
    out, stats = redact.redact_object(copy.deepcopy(obj), redact.Options())
    text = out["data"]["alertmanager.yml"]
    for secret in ("path-w1", "path-s1", "rk-p1", "path-p2"):
        assert secret not in text
    for kept in ("name: team-a", "name: team-b", "webhook_configs:", "send_resolved: true", "channel: '#ops'"):
        assert kept in text
    assert out["data"]["other"] == "plain"
    assert stats.kinds.get("alertmanager", 0) >= 4


def test_an_alertmanager_config_read_as_json_objects_loses_its_secret_strings():
    crd = {
        "kind": "AlertmanagerConfig",
        "spec": {
            "route": {"receiver": "a"},
            "receivers": [{
                "name": "a",
                "webhookConfigs": [{"url": "http://j.example.invalid/path-j1", "sendResolved": True,
                                    "httpConfig": {"authorization": {"credentials": {"name": "s", "key": "k"}}}}],
                "slackConfigs": [{"apiURL": {"name": "s", "key": "u"}, "channel": "#ops"}],
            }],
        },
    }
    am = {
        "global": {"slack_api_url": "http://j.example.invalid/path-j2", "resolve_timeout": "5m"},
        "route": {"receiver": "a"},
        "receivers": [{"name": "b", "pagerduty_configs": [{"routing_key": "rk-j4", "url": "http://j.example.invalid/path-j5"}]}],
    }
    for obj in (crd, am):
        out, stats = redact.redact_object(copy.deepcopy(obj), redact.Options())
        text = str(out)
        assert "path-j" not in text and "rk-j4" not in text
        assert stats.kinds.get("alertmanager", 0) >= 1
    out, _ = redact.redact_object(copy.deepcopy(crd), redact.Options())
    spec = out["spec"]
    assert spec["receivers"][0]["name"] == "a" and spec["route"] == {"receiver": "a"}
    assert spec["receivers"][0]["webhookConfigs"][0]["sendResolved"] is True
    assert spec["receivers"][0]["slackConfigs"][0] == {"apiURL": {"name": "s", "key": "u"}, "channel": "#ops"}
    other = {"links": {"url": "http://k.example.invalid/x"}, "items": [{"webhook_configs": [{"url": "http://k.example.invalid/y"}]}]}
    assert redact.redact_object(copy.deepcopy(other), redact.Options())[0] == other


def _last_applied() -> str:
    obj = {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "am"}, "data": {"alertmanager.yml": CONFIG}}
    return json.dumps(obj, separators=(",", ":")) + "\n"


def test_the_last_applied_copy_of_a_configmap_is_masked_in_an_object_and_in_yaml_text():
    la = _last_applied()
    obj = {"kind": "ConfigMap", "metadata": {"name": "am", "annotations": {"kubectl.kubernetes.io/last-applied-configuration": la, "other": "plain"}}}
    out, stats = redact.redact_object(copy.deepcopy(obj), redact.Options())
    anno = out["metadata"]["annotations"]
    for secret in ("path-w1", "path-s1", "rk-p1", "path-p2"):
        assert secret not in anno["kubectl.kubernetes.io/last-applied-configuration"]
    assert anno["other"] == "plain" and anno["kubectl.kubernetes.io/last-applied-configuration"].endswith("\n")
    assert '"name":"am"' in anno["kubectl.kubernetes.io/last-applied-configuration"]
    assert stats.kinds.get("alertmanager", 0) >= 1
    for form in ("|\n      " + la.strip(), "'" + la.strip().replace("'", "''") + "'"):
        text = "metadata:\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: " + form + "\n  name: am\n"
        res, _ = redact.redact_text(text, redact.Options())
        assert not any(s in res for s in ("path-w1", "path-s1", "rk-p1", "path-p2")), res
        assert "name: am" in res


def test_alertmanagers_own_secret_mark_is_rewritten_and_not_counted():
    text = "receivers:\n- name: a\n  webhook_configs:\n  - url: <secret>\n  slack_configs: [{api_url: <secret>}]\n"
    out, stats = redact.redact_text(text, redact.Options())
    assert "<secret>" not in out and out.count("<REDACTED:alertmanager_secret>") == 2
    assert stats.kinds.get("alertmanager", 0) == 0
    obj = {"receivers": [{"name": "a", "webhook_configs": [{"url": "<secret>"}]}]}
    out, stats = redact.redact_object(copy.deepcopy(obj), redact.Options())
    assert out["receivers"][0]["webhook_configs"][0]["url"] == "<REDACTED:alertmanager_secret>"
    assert stats.kinds.get("alertmanager", 0) == 0


def test_a_last_applied_annotation_that_is_not_whole_json_is_masked_whole():
    key = "kubectl.kubernetes.io/last-applied-configuration"
    cut = '{"apiVersion":"v1","data":{"alertmanager.yml":"receivers:\\n- name: a\\n  webhook_configs:\\n  - url: http://a.example.invalid/w1\\n"},"kind":"Conf'
    obj = {"kind": "ConfigMap", "metadata": {"name": "am", "annotations": {key: cut, "other": "plain"}}}
    out, _ = redact.redact_object(copy.deepcopy(obj), redact.Options())
    assert out["metadata"]["annotations"][key] == "<REDACTED:secret>" and out["metadata"]["annotations"]["other"] == "plain"
    whole = '{"apiVersion":"v1","kind":"Service","metadata":{"name":"s"}}'
    obj = {"kind": "Service", "metadata": {"name": "s", "annotations": {key: whole}}}
    assert redact.redact_object(copy.deepcopy(obj), redact.Options())[0] == obj


def test_the_rule_follows_the_key_name_switch():
    opts = redact.Options(disabled={"key_name"})
    out, _ = redact.redact_text(CONFIG, opts)
    assert "path-w1" in out


def test_a_text_that_is_not_an_alertmanager_config_is_left_alone():
    text = "links:\n  url: http://d.example.invalid/x\nfoo_configs:\n- url: http://d.example.invalid/y\n"
    assert redact.redact_text(text, redact.Options())[0] == text
