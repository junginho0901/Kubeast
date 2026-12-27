"""Whether an object's name is one a workload's controller makes. "<workload>-…" alone also takes a sibling's objects
(cart, cart-api)."""

from __future__ import annotations

import re

# What follows a workload's name in the name of its ReplicaSet (the template hash), of its pod (that and a random suffix, a
# StatefulSet's ordinal, a DaemonSet's or Job's suffix, an indexed Job's index and suffix, a CronJob's Job's number). The
# API server makes hashes and suffixes of letters without a vowel and of digits without 0, 1 and 3 (a template hash of
# only the ten in _SAFE), so the next part of a sibling's name ("api", "worker", "v1", "oauth2") is none. A hash is
# held to those ten, as tool-server and the frontend hold it; a suffix only has to be no word (a digit, or no vowel).
# A hash is 2 or more long, without a digit 4 or more ("db" is a name), and a short number alone is an ordinal.
_SAFE = frozenset("bcdf456789")
# the longest generateName base the API server keeps before its five letters (63 in all): a longer one is cut
_BASE = 58
# a CronJob's Job: its schedule's minute, manual-<unix second> (k8s-service's TriggerCronJob) or manual-<3 random
# letters> (k9s), and that Job's pod, an indexed one too
_CRON_RUN = re.compile(r"(?:manual-(?:[0-9]{10}|[bcdfghjklmnpqrstvwxz2456789]{3})|[0-9]{8})(?:(?:-[0-9]{1,5})?-([a-z0-9]{5}))?")
# what a long Job name's cut leaves of the minute or the second ("manual-" cut short too). A second starts with 1 until
# 2033; the minute of a sibling CronJob "<name>-manual" does not, so that sibling's pods are not taken
_CUT_RUN = re.compile(r"manual-1[0-9]{0,9}|[0-9]{1,8}")
# k9s cuts a CronJob's name at 42 in its Job's, so after a longer one "manual-298" is another CronJob's minute
_K9S_RUN = re.compile(r"manual-[bcdfghjklmnpqrstvwxz2456789]{3}(?![0-9a-z])")


def _generated(part: str, least: int, most: int) -> bool:
    return least <= len(part) <= most and part.isalnum() and (not part.isalpha() or not set(part) & set("aeiou"))


def _hash(part: str) -> bool:
    return 2 <= len(part) <= 10 and set(part) <= _SAFE and (len(part) >= 4 or any(c.isdigit() for c in part))


def _suffix(part: str) -> bool:
    return _generated(part, 1, 5)


def owned(name: str, owner: str, kind: str) -> bool:
    """Whether `name` is the ReplicaSet or pod of `owner` of `kind` (lower case; "any" or "": any way such names are made)."""
    kind = kind or "any"
    head = owner + "-"
    if kind != "statefulset" and len(name) == _BASE + 5 and len(head) > _BASE - 11 and _suffix(name[_BASE:]):
        base = name[:_BASE]
        if base.startswith(head[:_BASE]):
            # what is left of a Deployment's hash (or a Job's index) after the workload's name: one part, never two
            raw = base[len(head):]
            rest = raw.removesuffix("-")
            index = kind not in ("deployment", "daemonset", "replicaset") and rest.isdigit()
            # a hash the cut took the dash (and maybe its end) from is whatever is left of it
            hashed = _hash(rest) if raw != rest else set(rest) <= _SAFE
            if not rest or index or kind not in ("daemonset", "replicaset") and hashed:
                return True
    if not name.startswith(head):
        return False
    if kind in ("cronjob", "any") and len(name) == _BASE + 5 and _suffix(name[_BASE:]):
        # the pod of a long Job name: "<job>-" cut at 58, or for an indexed Job the name cut before "-<index>-"
        cut = re.sub(r"-[0-9]{1,5}-\Z", "", name[:_BASE])[len(head):]
        # a "run now" Job is 63 at most, so a name over 45 has none
        if not cut or len(owner) <= 45 and "manual-".startswith(cut) or _CUT_RUN.fullmatch(cut):
            return True
    run = _CRON_RUN.fullmatch(name[len(head):]) if kind in ("cronjob", "any") else None
    if run and (run[1] is None or _suffix(run[1])) and (len(owner) <= 42 or not _K9S_RUN.match(name, len(head))):
        return True
    parts = name[len(head):].split("-")
    ordinal = len(parts) == 1 and parts[0].isdigit()
    if kind == "statefulset":
        return ordinal
    one = len(parts) == 1 and _suffix(parts[0])
    if kind == "replicaset":
        return one
    # "<part>-<digits>" with fewer digits than a random suffix has is a StatefulSet's pod (cart-mysql-0)
    pod = len(parts) == 2 and _suffix(parts[1]) and not (parts[1].isdigit() and len(parts[1]) < 5)
    hashed = _hash(parts[0]) and (pod or len(parts) == 1 and not (ordinal and len(parts[0]) < 5))
    if kind == "deployment":
        return hashed
    indexed = len(parts) == 2 and parts[0].isdigit() and _suffix(parts[1])
    if kind == "daemonset":
        return one  # "<hash>-<5 letters>" after a DaemonSet's name is a Deployment's pod
    if kind == "job":
        return one or hashed or indexed
    return ordinal or one or hashed or indexed


def names_owned(owner: str, kind: str, text: str) -> bool:
    """Whether a text names a ReplicaSet or pod of `owner`."""
    found = re.finditer(r"(?<![A-Za-z0-9_-])" + re.escape(owner) + r"-[a-z0-9-]+", text or "")
    return any(owned(m.group(0).rstrip("-"), owner, kind) for m in found)
