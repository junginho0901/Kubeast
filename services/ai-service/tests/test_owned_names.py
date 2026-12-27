"""A workload's pods and ReplicaSets are told by the names its controller gives them (app/services/owned_names.py): a
sibling's whose name starts with its own (cart, cart-api) is not counted as its own, at any check of the cause mode."""
import json
import random
from pathlib import Path
from types import SimpleNamespace

from app.services import cause_object
from app.services.ai import cause_brief, cause_mode, cause_verify, path_objects
from app.services.ai.cause_verify import Call, Ref
from app.services.owned_names import names_owned, owned
from tests.test_cause_object import NS, block, cause, timeline
from tests.test_cause_verify import YAML, answer, calls, line
from tests.test_cause_verify import block as rca

OWN = "cart-7d9f8b6c5d-x2x4k"
SIBLING = "cart-api-7d9f8b6c5d-x2x4k"


def test_names_a_controller_makes():
    for name, owner, kind, want in [
        (OWN, "cart", "deployment", True), (SIBLING, "cart", "deployment", False), (SIBLING, "cart", "any", False),
        ("cart-7d9f8b6c5d", "cart", "deployment", True), ("cart-api-7d9f8b6c5d", "cart", "deployment", False),
        # one digit alone is a sibling's name part (DaemonSet cart-4), not a hash
        ("cart-4-x2x4k", "cart", "deployment", False), ("cart-4", "cart", "any", True),
        ("cart-12", "cart", "statefulset", True), ("cart-api-0", "cart", "statefulset", False),
        ("cart-x2x4k", "cart", "daemonset", True), ("cart-api-x2x4k", "cart", "daemonset", False),
        ("load-3-x2x4k", "load", "job", True), ("sweep-29123456-x2x4k", "sweep", "cronjob", True),
        ("n" * 52 + "-7d9f8x2x4k", "n" * 52, "deployment", True), ("n" * 58 + "x2x4k", "n" * 60, "deployment", True),
    ]:
        assert owned(name, owner, kind) is want, (name, owner, kind)
    assert names_owned("cart", "deployment", f"pod/{OWN}  0/1  CrashLoopBackOff")
    assert not names_owned("cart", "deployment", f"pod/{SIBLING}  0/1  CrashLoopBackOff")


def test_a_read_of_a_siblings_pod_is_not_of_the_cause():
    def read(kind, name):
        return SimpleNamespace(namespace="shop", kind=kind, name=name)

    assert cause_object._of(read("pod", OWN), "deployment", "shop", "cart")
    assert not cause_object._of(read("pod", SIBLING), "deployment", "shop", "cart")
    assert cause_object._of(read("deployment", "cart"), "pod", "shop", OWN)
    assert not cause_object._of(read("deployment", "cart"), "pod", "shop", SIBLING)


def test_a_siblings_image_change_is_not_offered_for_a_pod():
    def run(pod):
        return cause_object.check(block(cause(f"Pod/{NS}/{pod}")), [timeline(
            {"when": "2026-10-13T11:50:00Z", "kind": "Deployment", "name": "cart", "namespace": NS, "what": "rollout",
             "from": 3, "to": 4, "changed": [{"field": "image", "container": "api", "from": "a:1", "to": "a:2"}]})])

    assert run(OWN) is not None
    assert run(SIBLING) is None


def test_the_cause_checks_take_the_workloads_own_parts_only():
    cart = Ref("deployment", "shop", "cart")
    assert cause_verify._part(OWN, cart) and not cause_verify._part(SIBLING, cart)
    assert cause_verify._part("cart", Ref("pod", "shop", OWN)) and not cause_verify._part("cart", Ref("pod", "shop", SIBLING))
    assert cause_verify._names_a_part(cart, f"{OWN} Running") and not cause_verify._names_a_part(cart, f"{SIBLING} Running")
    assert path_objects._is_of(Ref("pod", "shop", OWN), cart) and not path_objects._is_of(Ref("pod", "shop", SIBLING), cart)
    key = ("Deployment", "shop", "cart")
    assert cause_brief._owns_pod(key, OWN) and not cause_brief._owns_pod(key, SIBLING)


def test_a_siblings_failing_line_does_not_show_the_workload_failing():
    cart = Ref("deployment", "shop", "cart")

    def call(pod):
        return Call(3, "k8s_get_events", {"namespace": "shop"}, True, f"Back-off restarting failed container in pod {pod}")

    assert path_objects._failing_call(cart, [call(OWN)]) == 3
    assert path_objects._failing_call(cart, [call(SIBLING)]) is None


def test_a_siblings_error_log_is_not_the_asked_workloads():
    def turn(pod):
        text = f"# Pod log of shop/{pod}\nE ×3 L1→L9 08:00:00 still: boom\n"
        return SimpleNamespace(asked=("shop", ["cart"]), calls=[Call(2, "k8s_get_pod_logs", {}, True, text)])

    method = next(v for v in vars(cause_mode).values() if isinstance(v, type) and "_asked_logs_with_errors" in vars(v))
    assert method._asked_logs_with_errors(turn(OWN)) == [2]
    assert method._asked_logs_with_errors(turn(SIBLING)) == []


def test_the_names_tool_server_judges_are_judged_the_same():
    path = Path(__file__).resolve().parents[2] / "tool-server" / "testdata" / "owned_names.cases.json"
    cases = json.loads(path.read_text())
    assert len(cases) >= 40
    wrong = [c for c in cases if owned(c["name"], c["workload"], c["kind"].lower()) is not c["own"]]
    assert wrong == []


def test_no_pod_of_its_own_is_missed_at_any_length():
    safe, rand = "bcdfghjklmnpqrstvwxz2456789", random.Random(1)

    def made(n):
        return "".join(rand.choice(safe) for _ in range(n))

    def pod(base):
        return base[:58] + made(5)

    for length in range(1, 64):
        w = "n" * length
        for _ in range(40):
            h = "".join(rand.choice("456789bcdf") for _ in range(rand.randint(6, 10)))
            assert owned(pod(f"{w}-{h}-"), w, "deployment"), (length, h)
            assert owned(pod(f"{w}-"), w, "daemonset") and owned(pod(f"{w}-"), w, "job")


def test_a_sibling_statefulset_or_workload_is_not_the_causes():
    cart = Ref("deployment", "shop", "cart")
    for name in ("cart-mysql-0", "cart-v2-0"):
        assert not cause_verify._part(name, cart, "pod") and not cause_verify._part(name, cart)
    for kind, name in (("deployment", "cart-v2"), ("statefulset", "cart-mysql"), ("daemonset", "cart-v2"), ("job", "cart-v2")):
        assert not cause_verify._same(Ref(kind, "shop", name), cart), (kind, name)
    assert cause_verify._same(Ref("replicaset", "shop", "cart-7d9f8b6c5d"), cart)
    # the owner of a pod or ReplicaSet that is the cause is still its own
    assert cause_verify._same(Ref("daemonset", "shop", "cart-v2"), Ref("pod", "shop", "cart-v2-x2x4k"))
    assert cause_verify._same(Ref("job", "shop", "sweep-29123456"), Ref("cronjob", "shop", "sweep"))


def test_a_changed_configmap_named_after_the_workload_is_offered():
    row = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                       "changed_near": [{"when": "2026-11-30T11:54:00Z", "kind": "ConfigMap", "name": "app-1-config",
                                         "what": "written", "relation": "config", "from_start": "4m10s before"}]}]}
    cs = calls(("issues", {"namespace": "ns-1"}, row), YAML)
    text = answer("## Root cause\nDeployment app-1 crashes.", rca("Deployment/ns-1/app-1", started_at="2026-11-30T11:58:00Z"))
    assert "ConfigMap/ns-1/app-1-config changed" in line(text, cs, "victim")


def test_a_call_that_names_a_sibling_workload_does_not_read_the_cause():
    cart = Ref("deployment", "shop", "cart")

    def yaml_of(name):
        return Call(1, "k8s_get_resource_yaml", {"resource_type": "deployment", "name": name, "namespace": "shop"}, True, "x")

    assert cause_verify._targets(yaml_of("cart"), cart)
    assert not cause_verify._targets(yaml_of("cart-v2"), cart)


def test_a_report_that_states_a_sibling_workload_differs_from_the_block():
    cart = Ref("deployment", "shop", "cart")
    sibling = Ref("deployment", "shop", "cart-v2")
    stated = SimpleNamespace(refs=[sibling], main=sibling, text="Deployment cart-v2 is the cause")
    assert cause_verify._differ(cart, stated, "Deployment cart-v2 is the cause").check == "report_block_differ"


def test_a_cronjobs_run_now_and_indexed_pods_are_its_own():
    for name in ("cart-manual-1791581587", "cart-manual-1791581587-x2x4z", "cart-manual-1791581587-0-x2x4z",
                 "cart-28391040-0-x2x4z"):
        assert owned(name, "cart", "cronjob") and owned(name, "cart", "any"), name
        assert not owned(name, "cart", "deployment"), name
    # a sibling CronJob's scheduled Job (cart-manual), and a sibling's run now (cart-api)
    for name in ("cart-manual-28391040", "cart-manual-28391040-x2x4z", "cart-api-manual-1791581587-x2x4z"):
        assert not owned(name, "cart", "cronjob"), name


def test_no_cronjobs_pod_is_missed_at_any_length():
    """A CronJob's name is 52 or under, and its "run now" Job's 63 or under (name + 18). The Job's pod is "<job>-"
    cut at 58 and 5 letters; an indexed one keeps "-<index>-" and cuts the Job's name before it."""
    def pod(job, index=None):
        if index is None:
            return (job + "-")[:58] + "x2x4z"
        app = f"-{index}-"
        return job[:58 - len(app)] + app + "x2x4z"

    for length in range(1, 53):
        w = "n" * length
        jobs = [f"{w}-29859360"]
        if length <= 45:
            jobs.append(f"{w}-manual-1791581587")
        if length <= 42:  # k9s cuts a longer name at 42 in its Job's
            jobs.append(f"{w}-manual-x7k")
        for job in jobs:
            for index in (None, 0, 12, 999):
                name = pod(job, index)
                for kind in ("cronjob", "any"):
                    assert owned(name, w, kind), (length, index, kind, name)
                assert names_owned(w, "cronjob", f"pod {name} failed"), (length, index, name)


def test_another_workloads_pod_is_not_a_cronjobs_at_any_length():
    for length in range(1, 53):
        w = "n" * length
        others = [f"{w}-api-29859360", f"{w}-api-manual-1791581587", f"{w}-web-manual-x7k"]
        # a CronJob "<name>-manual": its scheduled Job, as long as the 8 digits are not all or cut off
        if length <= 41:
            others.append(f"{w}-manual-29859360")
        for job in others:
            name = (job + "-")[:58] + "x2x4z"
            assert not owned(name, w, "cronjob"), (length, name)
    # a Deployment's and a DaemonSet's pod of "<name>-manual"
    for name in ("cart-manual-7d9f8b6c5d-x2x4z", "cart-manual-x2x4z"):
        assert not owned(name, "cart", "cronjob"), name


def test_another_workloads_pod_is_not_a_cronjobs_by_what_a_cut_leaves():
    def pod(job):
        return (job + "-")[:58] + "mv7kg"

    # a CronJob "<name>-manual-<3 letters>": the letters read as k9s's, its schedule's minute as an index
    for length in range(1, 38):
        w = "n" * length
        assert not owned(f"{w}-manual-gcp-29859360-mv7kg", w, "cronjob"), length
    # at 46 letters and more no "run now" Job can be made (63 letters at most), so "manual" is another workload's
    for length in range(46, 52):
        w = "n" * length
        for base in (f"{w}-manual", f"{w}-manual-7d9f8b6c5d", f"{w}-manual-4d9f8b6c5d"):
            assert not owned(pod(base), w, "cronjob"), (length, base)
    # a CronJob "<name>-manual" whose minute is cut: a "run now" second starts with 1, the minute does not
    for length in range(1, 46):
        w = "n" * length
        for minute in ("29859360", "30239999"):
            assert not owned(pod(f"{w}-manual-{minute}"), w, "cronjob"), (length, minute)


def test_k9s_run_now_is_not_read_from_a_name_longer_than_k9s_keeps():
    """k9s cuts a name at 42 in its Job's, so past that "manual-298" is the minute of a CronJob "<name>-manual"."""
    for length, index in ((43, 17), (44, 7)):
        w = "n" * length
        app = f"-{index}-"
        name = f"{w}-manual-29859360"[:58 - len(app)] + app + "x2x4z"
        assert not owned(name, w, "cronjob"), (length, name)
