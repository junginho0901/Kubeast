#!/usr/bin/env python3
# Writes helm/kubeast/values.schema.json from helm/kubeast/values.yaml:
#   python3 scripts/values-schema.py helm/kubeast/values.yaml > helm/kubeast/values.schema.json
#   python3 scripts/values-schema.py --left-out helm/kubeast/values.yaml   the values paths the schema leaves out (OPEN)
# Each key values.yaml has gets the type of its default (a map stays open to keys it does not list); keys the schema
# does not list pass. Widened where the chart reads a value in more than one form (see DEFS). Left out: values the
# templates check themselves with their own message (OPEN). scripts/chart-values-schema.sh checks in CI that the
# schema is this script's output and has an entry for every values path.
# Python 3.9+, stdlib only. The reader below takes the YAML values.yaml is written in (block maps and lists, one-line
# [ ] and { }, quoted and plain scalars, | and > text) and reads plain scalars as YAML 1.1 does, as PyYAML's safe_load
# (yes, on and off are booleans); an anchor, alias, tag, second document or text over several lines stops it, naming
# the line.
import fnmatch
import json
import re
import sys

DEFS = {
    "switch": {
        "description": "true or false; a quoted \"false\" would turn the switch on",
        "type": ["boolean", "null"],
    },
    "wholeNumber": {
        "description": "a whole number, also written as a string of digits (quoted, --set-string) or empty",
        "anyOf": [{"type": ["integer", "null"]}, {"type": "string", "pattern": "^(-?[0-9]+)?$"}],
    },
    "number": {
        "description": "a number, also written as a string of one or empty",
        "anyOf": [{"type": ["number", "null"]}, {"type": "string", "pattern": "^(-?[0-9]+([.][0-9]+)?)?$"}],
    },
    "text": {
        "description": "a string; a number is taken too (cpu: 1), though a long one in a values file prints as 1.234567e+06",
        "type": ["string", "number", "null"],
    },
    "list": {"type": ["array", "null"]},
    "listOrText": {
        "description": "a list; the chart joins it with commas, so one string is read as one entry",
        "type": ["array", "string", "null"],
    },
    "map": {"type": ["object", "null"]},
    "labelName": {
        "description": "an annotation or label name (a Kubernetes qualified name), or empty",
        "type": ["string", "null"],
        "pattern": "^(([a-z0-9]([-a-z0-9]*[a-z0-9])?([.][a-z0-9]([-a-z0-9]*[a-z0-9])?)*/)?[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?)?$",
    },
    "currencyCode": {
        "description": "a three-letter currency code (KRW), or empty",
        "type": ["string", "null"],
        "pattern": "^([A-Za-z]{3})?$",
    },
    "scrapeInterval": {
        "description": "a whole number of s, m or h, at most 1h, or empty",
        "type": ["string", "null"],
        "pattern": "^$|^([1-9]|[1-9][0-9]{1,2}|[12][0-9]{3}|3[0-5][0-9]{2}|3600)s$|^([1-9]|[1-5][0-9]|60)m$|^1h$",
    },
    "stringMap": {
        "description": "a map of strings: the API server refuses true or 1 as an annotation (quote it, or --set-string)",
        "type": ["object", "null"],
        "additionalProperties": {"type": ["string", "null"]},
    },
}

# The templates check these themselves and say what to set (pdb.yaml, _helpers.tpl kubeast.preStopSeconds,
# checks/stream-caps.yaml, checks/cluster-header-wait.yaml, checks/db-connections.yaml, checks/replicas.yaml, the log
# store Service, its turns and the Helm revisions in configmap.yaml); the schema leaves them to that message.
OPEN = [
    "pdb.maxUnavailable",
    "podShutdown.preStopSeconds",
    "multicluster.maxTerminalsPerAccount",
    "multicluster.maxFollowedLogsPerAccount",
    "multicluster.maxStreamsPerServer",
    "multicluster.clusterHeaderWaitSec",
    "features.logSearch.service",
    "features.logSearch.proxy.concurrency",
    "features.logSearch.proxy.queueSeconds",
    "features.logSearch.urlConcurrency",
    "features.helmReleases.maxHistory",
    "features.helmReleases.hookTimeout",
    "postgresql.maxConnections",
    "postgresql.pool.*",
    "autoscaling.*.minReplicas",
    "autoscaling.*.maxReplicas",
    "autoscaling.*.targetCPUUtilizationPercentage",
]

# Lists the templates read with `join ","` (sprig's join takes one string as a list of one).
JOINED = [
    "auth.oidc.scopes",
    "auth.oidc.allowedDomains",
    "auth.oidc.roleMapping",
    "auth.oidc.clusterGroupMapping",
    "auth.oidc.clusterAddonGroupMapping",
    "auth.impersonation.sharedReadChecks.excludeClusters",
    "auth.accessRequests.roles",
    "nodeShell.images",
    "podDebug.images",
    "gatewayApi.policyKinds",
    "ai.baseUrlAllowedHosts",
    "ai.redaction.disable",
    "features.clusterStoreAllowedHosts",
    "features.alertInvestigation.severities",
    "features.hygiene.excludeNamespaces",
    "features.logFiles.paths",
    "features.tracing.traceIdLabels",
    "features.sharedWatch.excludeKinds",
    "features.sharedWatch.excludeClusters",
    "multicluster.execCommands",
    "alerting.engine.contactPointAllowedHosts",
]

# Maps copied into the manifest where Kubernetes takes strings only.
STRING_MAPS = ["podAnnotations.*"]

# Names of annotations or labels, held to the qualified-name form.
LABEL_NAMES = ["serviceKnowledge.keys.*"]

# Currency codes: k8s-service reads anything else as USD, so a mistyped one would mislabel the amounts.
CURRENCY_CODES = ["features.cost.currency"]

# Scrape intervals: k8s-service leaves out with a warning a text that is none, and reads the store as 15s.
SCRAPE_INTERVALS = ["features.prometheus.scrapeInterval"]

# Whole-number defaults that may take a fraction: the PromQL threshold.
FRACTION = ["metrics.prometheusRule.p95Seconds"]

LEFT_OUT = []


def matches(path, patterns):
    return any(fnmatch.fnmatchcase(path, p) and path.count(".") == p.count(".") for p in patterns)


def ref(name):
    return {"$ref": "#/definitions/" + name}


def node(value, path):
    if matches(path, OPEN):
        LEFT_OUT.append(path)
        return None
    if isinstance(value, dict):
        if not value:
            return ref("stringMap" if matches(path, STRING_MAPS) else "map")
        props = {}
        for k, v in value.items():
            s = node(v, f"{path}.{k}" if path else str(k))
            if s is not None:
                props[str(k)] = s
        out = {"type": ["object", "null"]} if path else {"type": "object"}
        if props:
            out["properties"] = props
        return out
    if isinstance(value, list):
        return ref("listOrText" if matches(path, JOINED) else "list")
    if isinstance(value, bool):
        return ref("switch")
    if isinstance(value, int):
        return ref("number" if matches(path, FRACTION) else "wholeNumber")
    if isinstance(value, float):
        return ref("number")
    if isinstance(value, str):
        if matches(path, CURRENCY_CODES):
            return ref("currencyCode")
        if matches(path, SCRAPE_INTERVALS):
            return ref("scrapeInterval")
        return ref("labelName" if matches(path, LABEL_NAMES) else "text")
    return {}


def dump(o, indent=0):
    """A map holding maps over several lines, anything else (a leaf's $ref, a definition) on one."""
    pad = "  " * indent
    if isinstance(o, dict) and any(isinstance(v, dict) for v in o.values()):
        items = [f"{pad}  {json.dumps(k)}: {dump(v, indent + 1)}" for k, v in o.items()]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    return json.dumps(o, ensure_ascii=False)


# YAML 1.1 plain scalars, as PyYAML's resolver reads them (first match wins).
BOOL = re.compile(r"^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$")
FLOAT = re.compile(r"^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?"
                   r"|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$")
INT = re.compile(r"^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+"
                 r"|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$")
NULL = re.compile(r"^(?:~|null|Null|NULL|)$")
TIMESTAMP = re.compile(r"^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|[ \t]+)[0-9]{1,2}"
                       r":[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9]{1,2}(?::[0-9]{2})?))?)$")
ESCAPES = {"0": "\0", "a": "\x07", "b": "\x08", "t": "\t", "\t": "\t", "n": "\n", "v": "\x0b", "f": "\x0c",
           "r": "\r", "e": "\x1b", " ": " ", '"': '"', "\\": "\\", "/": "/", "N": "\x85", "_": "\xa0",
           "L": chr(0x2028), "P": chr(0x2029)}
BLOCK_HEADER = re.compile(r"^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?(?:[ \t]+(?:#.*)?)?$")


class Timestamp:
    """A date or time, which the schema leaves open; kept apart from text as PyYAML gives a datetime."""

    def __init__(self, text):
        self.text = text


class Unread(Exception):
    pass


def sexagesimal(text, kind):
    total = kind(0)
    for part in text.split(":"):
        total = total * 60 + kind(part)
    return total


def resolve(text):
    if BOOL.match(text):
        return text.lower() in ("yes", "true", "on")
    if FLOAT.match(text):
        t = text.replace("_", "").lower()
        sign = -1 if t[0] == "-" else 1
        t = t.lstrip("+-")
        if t == ".inf":
            return sign * float("inf")
        if t == ".nan":
            return float("nan")
        return sign * (sexagesimal(t, float) if ":" in t else float(t))
    if INT.match(text):
        t = text.replace("_", "")
        sign = -1 if t[0] == "-" else 1
        t = t.lstrip("+-")
        if t.startswith("0b"):
            return sign * int(t[2:], 2)
        if t.startswith("0x"):
            return sign * int(t[2:], 16)
        if t != "0" and t[0] == "0":
            return sign * int(t, 8)
        return sign * (sexagesimal(t, int) if ":" in t else int(t))
    if text == "<<":
        raise ValueError("a merge key (<<)")
    if NULL.match(text):
        return None
    if TIMESTAMP.match(text):
        return Timestamp(text)
    if text == "=":
        raise ValueError("a value key (=)")
    return text


def lead(line):
    return len(line) - len(line.lstrip(" "))


def is_item(text):
    return text == "-" or text.startswith(("- ", "-\t"))


class Reader:
    def __init__(self, text):
        self.ends_in_break = text.endswith("\n")
        self.raw = text.lstrip(chr(0xFEFF)).replace("\r\n", "\n").split("\n")
        if self.ends_in_break:
            self.raw.pop()
        self.i = 0
        self.cols = {}
        # a --- before the one document starts it
        for n, line in enumerate(self.raw):
            if line.strip(" \t") and not line.lstrip(" \t").startswith("#"):
                if re.match(r"^---(?:[ \t]+#.*)?[ \t]*$", line):
                    self.raw[n] = ""
                break

    def fail(self, what, line=None):
        raise Unread(f"line {(self.i if line is None else line) + 1}: {what}")

    def peek(self):
        """(column, text) of the next line with content; None past the last."""
        while self.i < len(self.raw):
            line = self.raw[self.i]
            col = self.cols.get(self.i, lead(line))
            text = line[col:]
            stripped = text.strip(" \t")
            if not stripped or stripped.startswith("#"):
                self.i += 1
                continue
            if text.startswith("\t"):
                self.fail("a tab in the indentation")
            if col == 0 and (text.startswith(("---", "...", "%"))):
                self.fail("a document marker or directive (one document of block YAML is read here)")
            return col, text.rstrip(" \t")
        return None

    def take(self):
        self.i += 1

    def read(self):
        p = self.peek()
        if p is None:
            self.fail("no values")
        out = self.block(p[0])
        if self.peek() is not None:
            self.fail("not part of the values above it (indentation)")
        if not isinstance(out, dict):
            self.fail("the values are not a map", 0)
        return out

    def block(self, col):
        return self.items(col) if is_item(self.peek()[1]) else self.entries(col)

    def items(self, col):
        out = []
        while True:
            p = self.peek()
            if p is None or p[0] < col or (p[0] == col and not is_item(p[1])):
                return out
            if p[0] > col:
                self.fail("more indented than the list it is in")
            rest = p[1][1:]
            inner = col + 1 + lead(rest.replace("\t", " "))
            text = rest.lstrip(" \t")
            if text and not text.startswith("#") and (is_item(text) or self.key(text) is not None):
                self.cols[self.i] = inner
                out.append(self.block(inner))
            else:
                self.take()
                out.append(self.value(text, col, False))

    def entries(self, col):
        out = {}
        while True:
            p = self.peek()
            if p is None or p[0] < col:
                return out
            if p[0] > col:
                self.fail("more indented than the key above it")
            kv = self.key(p[1])
            if kv is None:
                self.fail("not a key: value line")
            self.take()
            key, rest = kv
            out[key] = self.value(rest, col, True)

    def key(self, text):
        """(key, the text after its colon) when text starts with a key, else None."""
        if text[0] in "[{":
            return None
        if text[0] in "\"'":
            key, end = self.quoted(text, 0)
            after = text[end:].lstrip(" \t")
            if after[:1] == ":" and after[1:2] in ("", " ", "\t"):
                return key, after[1:]
            return None
        for j, ch in enumerate(text):
            if ch == "#" and j and text[j - 1] in " \t":
                return None
            if ch == ":" and text[j + 1:j + 2] in ("", " ", "\t"):
                name = text[:j].rstrip(" \t")
                if not name or name[0] in "-?:,[]{}#&*!|>%@`" and not (name[0] in "-?:" and name[1:2] not in " \t"):
                    self.fail("a key that is empty or starts with an anchor, alias, tag or the like")
                try:
                    key = resolve(name)
                except ValueError as e:
                    self.fail(f"{e} is not read here")
                if isinstance(key, Timestamp):
                    self.fail("a date as a key")
                return key, text[j + 1:]
        return None

    def value(self, text, col, in_map):
        """The value of a key at col (in_map) or of a list item at col, from the rest of its line on."""
        text = text.lstrip(" \t")
        if not text or text.startswith("#"):
            p = self.peek()
            if p and (p[0] > col or (in_map and p[0] == col and is_item(p[1]))):
                if is_item(p[1]) or self.key(p[1]) is not None:
                    return self.block(p[0])
                # a value of its own on the next line ([] under the key)
                self.take()
                return self.value(p[1], col, in_map)
            return None
        if text[0] in "|>":
            return self.text_block(text, col)
        if text[0] in "[{":
            value, end = self.flow(text, 0)
        elif text[0] in "\"'":
            value, end = self.quoted(text, 0)
        elif text[0] in "&*!%@`,]}" or is_item(text) or text[0] in "?:" and text[1:2] in ("", " ", "\t"):
            self.fail(f"a value starting with {text[0]!r} (anchor, alias, tag or the like) is not read here", self.i - 1)
        else:
            value, end = self.plain(text, 0, False)
            if end < len(text) and text[end] == ":":
                self.fail("a key: value after a key on the same line", self.i - 1)
        rest = text[end:]
        if rest.strip(" \t") and not (rest[0] in " \t" and rest.lstrip(" \t").startswith("#")):
            self.fail("more on the line after the value", self.i - 1)
        p = self.peek()
        if p and p[0] > col:
            self.fail("more indented than the key above it: text over several lines is not read here")
        return value

    def plain(self, text, pos, flow):
        stop = ",[]{}?" if flow else ""
        end = pos
        j = pos
        while j < len(text):
            ch = text[j]
            if ch in " \t":
                j += 1
                continue
            if ch == "#" and text[j - 1] in " \t":
                break
            if ch in stop or ch == ":" and (j + 1 == len(text) or text[j + 1] in " \t" + (",[]{}" if flow else "")):
                break
            j += 1
            end = j
        if end == pos:
            self.fail("an empty value in [ ] or { }", self.i - 1)
        try:
            return resolve(text[pos:end]), end
        except ValueError as e:
            self.fail(f"{e} is not read here", self.i - 1)

    def quoted(self, text, pos):
        q = text[pos]
        out = []
        j = pos + 1
        while j < len(text):
            ch = text[j]
            if q == "'" and ch == "'":
                if text[j + 1:j + 2] == "'":
                    out.append("'")
                    j += 2
                    continue
                return "".join(out), j + 1
            if q == '"' and ch == '"':
                return "".join(out), j + 1
            if q == '"' and ch == "\\":
                code = text[j + 1:j + 2]
                size = {"x": 2, "u": 4, "U": 8}.get(code)
                if code in ESCAPES:
                    out.append(ESCAPES[code])
                    j += 2
                elif size and re.fullmatch("[0-9A-Fa-f]{%d}" % size, text[j + 2:j + 2 + size]):
                    out.append(chr(int(text[j + 2:j + 2 + size], 16)))
                    j += 2 + size
                else:
                    self.fail("an escape in double quotes that YAML does not have", self.i - 1)
                continue
            out.append(ch)
            j += 1
        self.fail("quoted text over several lines is not read here", self.i - 1 if self.i else 0)

    def flow(self, text, pos):
        """A [ ] or { } closed on its line."""
        close = "]" if text[pos] == "[" else "}"
        out = [] if close == "]" else {}
        j = pos + 1
        while True:
            j = self.space(text, j)
            if j < len(text) and text[j] == close:
                return out, j + 1
            first, j = self.flow_node(text, j)
            j = self.space(text, j)
            if close == "}" and isinstance(first, (list, dict)) or close == "]" and text[j:j + 1] == ":":
                self.fail("a key: value in [ ] or a [ ] or { } as a key is not read here", self.i - 1)
            if j < len(text) and text[j] == ":":
                j = self.space(text, j + 1)
                second, j = (None, j) if j < len(text) and text[j] in ",}" else self.flow_node(text, j)
                j = self.space(text, j)
            elif close == "}":
                second = None
            if close == "]":
                out.append(first)
            else:
                out[first] = second
            if j < len(text) and text[j] == ",":
                j += 1
            elif not (j < len(text) and text[j] == close):
                self.fail("a [ ] or { } not closed on its line is not read here", self.i - 1)

    def flow_node(self, text, j):
        if j >= len(text) or text[j] == "#":
            self.fail("a [ ] or { } not closed on its line is not read here", self.i - 1)
        ch = text[j]
        if ch in "[{":
            return self.flow(text, j)
        if ch in "\"'":
            return self.quoted(text, j)
        if ch in "&*!|>%@`#,[]{}" or ch in "?:" and text[j + 1:j + 2] in ("", " ", "\t", ",", "[", "]", "{", "}"):
            self.fail(f"a value in [ ] or {{ }} starting with {ch!r} is not read here", self.i - 1)
        return self.plain(text, j, True)

    def space(self, text, j):
        while j < len(text) and text[j] in " \t":
            j += 1
        if j < len(text) and text[j] == "#":
            self.fail("a [ ] or { } not closed on its line is not read here", self.i - 1)
        return j

    def text_block(self, header, col):
        """| or > text, as PyYAML's scan_block_scalar reads it."""
        m = BLOCK_HEADER.match(header)
        if not m:
            self.fail("a | or > header YAML does not have", self.i - 1)
        folded = m.group(1) == ">"
        chomp = m.group(2) or m.group(5)
        step = int(m.group(3) or m.group(4) or 0)
        least = max(col + 1, 1)
        raw = self.raw
        if step:
            indent = least + step - 1
            breaks = self.breaks(indent)
        else:
            most = 0
            breaks = []
            while self.i < len(raw) and not raw[self.i].strip(" "):
                most = max(most, len(raw[self.i]))
                breaks.append("\n")
                self.i += 1
            if self.i < len(raw):
                most = max(most, lead(raw[self.i]))
            indent = max(least, most)
        chunks = []
        line_break = ""
        while self.i < len(raw) and lead(raw[self.i]) >= indent:
            chunks.extend(breaks)
            line = raw[self.i]
            first = line[indent] not in " \t"
            chunks.append(line[indent:])
            line_break = "\n" if self.i + 1 < len(raw) or self.ends_in_break else ""
            self.i += 1
            breaks = self.breaks(indent)
            if not (self.i < len(raw) and lead(raw[self.i]) >= indent):
                break
            if folded and line_break == "\n" and first and raw[self.i][indent] not in " \t":
                if not breaks:
                    chunks.append(" ")
            else:
                chunks.append(line_break)
        if chomp != "-":
            chunks.append(line_break)
        if chomp == "+":
            chunks.extend(breaks)
        return "".join(chunks)

    def breaks(self, indent):
        """The empty lines from here on, up to text at indent or a line less indented."""
        out = []
        while self.i < len(self.raw):
            line = self.raw[self.i]
            if line.strip(" ") or len(line) > indent:
                return out
            out.append("\n")
            self.i += 1
        return out


def main():
    args = sys.argv[1:]
    left_out = args[:1] == ["--left-out"]
    if left_out:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: python3 scripts/values-schema.py [--left-out] VALUES_YAML")
    with open(args[0], encoding="utf-8") as f:
        try:
            values = Reader(f.read()).read()
        except Unread as e:
            sys.exit(f"{args[0]}: {e}")
    root = node(values, "")
    if left_out:
        print("\n".join(LEFT_OUT))
        return
    schema = {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "Kubeast chart values",
        "description": "The type of each value values.yaml has; a key not listed here passes. "
                       "Some values are checked by the templates instead, with their own message.",
        "definitions": DEFS,
        "type": "object",
        "properties": root["properties"],
    }
    print(dump(schema))


if __name__ == "__main__":
    main()
