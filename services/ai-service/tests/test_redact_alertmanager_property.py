"""Properties of the Alertmanager rule over generated configurations. Go twin:
services/pkg/redact/alertmanager_property_test.go."""
import random
import time

import pytest
import yaml

from app.services import redact

_WRAP = "SEC{0}Q{1}Z{0}END"


class _Gen:
    def __init__(self, seed):
        self.r = random.Random(seed)
        self.n = 0

    def secret(self, flow=False):
        """A value as it is written: plain, single-quoted or double-quoted."""
        self.n += 1
        style = self.r.choice(["plain", "single", "double"])
        chars = "ab-_." if style == "plain" else "ab-_.:'\"#,[]{} "
        v = _WRAP.format(self.n, "".join(self.r.choice(chars) for _ in range(self.r.randint(0, 6))))
        if style == "single":
            return "'" + v.replace("'", "''") + "'"
        if style == "double":
            return '"' + v.replace("\\", "\\\\").replace('"', '\\"') + '"'
        return v

    def items(self):
        return [self.secret() for _ in range(self.r.randint(1, 3))]

    def secret_list(self, key, ind):
        """`key:` and a list of secrets, in one of the ways to write it."""
        shape = self.r.choice(["block", "same_column", "line", "lines"])
        v = self.items()
        pad = " " * ind
        if shape == "line":
            return f"{pad}{key}: [{', '.join(v)}]\n"
        if shape == "lines":
            return f"{pad}{key}: [{v[0]}," + "".join(f"\n{pad}  {x}," for x in v[1:]) + f"\n{pad}  ]\n"
        inner = pad + ("  " if shape == "block" else "")
        return f"{pad}{key}:\n" + "".join(f"{inner}- {x}\n" for x in v)

    def headers(self, ind):
        pad = " " * ind
        out = f"{pad}http_headers:\n"
        for name in self.r.sample(["X-A", "X.B", "X~C", "Trace"], self.r.randint(1, 2)):
            if self.r.random() < 0.3:
                out += f"{pad}  {name}: {{secrets: [{', '.join(self.items())}], values: [keep-{name}]}}\n"
            else:
                out += f"{pad}  {name}:\n" + self.secret_list("secrets", ind + 4) + f"{pad}    values: [keep-{name}]\n"
        return out

    def http_config(self, ind):
        pad = " " * ind
        shape = self.r.choice(["headers", "proxy", "proxy_flow", "proxy_flow_item"])
        names = self.r.sample(["Proxy-A", "X.B", "X~C"], self.r.randint(1, 2))
        if shape == "proxy_flow_item":
            inner = ", ".join(f"{n}: [{', '.join(self.items())}]" for n in names)
            return f"{pad}http_config: {{proxy_connect_header: {{{inner}}}, follow_redirects: true}}\n"
        out = f"{pad}http_config:\n"
        if shape == "headers":
            out += self.headers(ind + 2)
        elif shape == "proxy":
            out += f"{pad}  proxy_connect_header:\n" + "".join(self.secret_list(n, ind + 4) for n in names)
        else:
            inner = ", ".join(f"{n}: [{', '.join(self.items())}]" for n in names)
            out += f"{pad}  proxy_connect_header: {{{inner}}}\n"
        return out + f"{pad}  follow_redirects: true\n"

    def receiver(self, name):
        out = f"- name: {name}\n  webhook_configs:\n"
        for _ in range(self.r.randint(1, 2)):
            if self.r.random() < 0.2:
                out += f"  - {{url: {self.secret()}, send_resolved: false}}\n"
            else:
                out += f"  - url: {self.secret()}\n    send_resolved: true\n" + self.http_config(4)
                out += "    max_alerts: 0\n"
        return out

    def config(self, receivers=2):
        out = "global:\n  resolve_timeout: 5m\n"
        if self.r.random() < 0.5:
            out += f"  slack_api_url: {self.secret()}\n" + self.http_config(2)
        out += "route:\n  receiver: r0\n  matchers:\n  - severity=\"critical\"\n  group_by: [alertname]\n"
        out += "receivers:\n" + "".join(self.receiver(f"r{i}") for i in range(receivers))
        return out + "inhibit_rules:\n- equal: [alertname]\n"


def _holds_secret(v):
    if isinstance(v, str):
        return "SEC" in v
    if isinstance(v, list):
        return any(_holds_secret(x) for x in v)
    return isinstance(v, dict) and any(_holds_secret(x) for x in v.values())


def _same(a, b, path):
    """b is a with its secrets masked and nothing else changed."""
    if isinstance(a, str) and "SEC" in a:
        assert isinstance(b, str) and b.startswith("<REDACTED:"), (path, b)
    elif isinstance(a, list) and a and all(_holds_secret(x) and isinstance(x, str) for x in a):
        for x in b if isinstance(b, list) else [b]:
            assert isinstance(x, str) and x.startswith("<REDACTED:"), (path, b)
    elif isinstance(a, dict):
        assert isinstance(b, dict) and list(a) == list(b), (path, a, b)
        for k in a:
            _same(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list):
        assert isinstance(b, list) and len(a) == len(b), (path, a, b)
        for i, x in enumerate(a):
            _same(x, b[i], f"{path}[{i}]")
    else:
        assert a == b, (path, a, b)


@pytest.mark.parametrize("seed", range(10))
def test_generated_configs_lose_their_secrets_and_nothing_else(seed):
    g = _Gen(seed)
    for _ in range(100):
        first = g.n
        text = g.config()
        out, _ = redact.redact_text(text, redact.Options())
        for n in range(first + 1, g.n + 1):
            assert f"SEC{n}Q" not in out and f"Z{n}END" not in out, (n, text, out)
        try:
            _same(yaml.safe_load(text), yaml.safe_load(out), "")
        except (AssertionError, yaml.YAMLError) as e:
            raise AssertionError(f"{e}\n--- input\n{text}--- output\n{out}") from None


class _Value(str):
    style = None


class _Braces(dict):
    pass


class _Dumper(yaml.SafeDumper):
    def ignore_aliases(self, data):
        return isinstance(data, str)


_Dumper.add_representer(_Value, lambda d, v: d.represent_scalar("tag:yaml.org,2002:str", str(v), style=v.style))
_Dumper.add_representer(_Braces, lambda d, v: d.represent_mapping("tag:yaml.org,2002:map", v, flow_style=True))


class _Written:
    """A configuration as an encoder writes it: folded, literal and quoted values over lines, braces over lines,
    anchors and aliases, comments and CRLF line ends."""

    def __init__(self, seed):
        self.r = random.Random(seed)
        self.n = 0

    def value(self, chars, size, styles):
        self.n += 1
        v = _Value(f"SEC{self.n}Q" + "".join(self.r.choice(chars) for _ in range(size)) + f"Z{self.n}END")
        v.style = self.r.choice(styles)
        return v

    def url(self):
        # a URL written over lines is another rule's; here it stays on one
        return self.value("ab-_.", self.r.randint(0, 8), [None, '"', "'"])

    def secret(self):
        chars = self.r.choice(["ab-_.", "ab cd", "ab cd;=/", "ab\n cd", "a'\"#:,[]{} -&*!|>%"])
        size = self.r.randint(60, 140) if chars == "ab cd;=/" else self.r.randint(0, 8)
        return self.value(chars, size, [None, None, None, '"', "'", "|", ">"])

    def items(self):
        return [self.secret() for _ in range(self.r.randint(1, 3))]

    def http_config(self):
        kind = self.r.choice(["headers", "proxy", "both"])
        out = {}
        if kind != "proxy":
            names = self.r.sample(["X-A", "X.B", "X~C", "-X", "Trace"], self.r.randint(1, 3))
            out["http_headers"] = {n: {"secrets": self.items(), "values": ["keep-" + n]} for n in names}
        if kind != "headers":
            names = self.r.sample(["Proxy-A", "X.B", "X~C"], self.r.randint(1, 2))
            out["proxy_connect_header"] = {n: self.items() for n in names}
        out["follow_redirects"] = True
        return out

    def config(self):
        out = {"global": {"resolve_timeout": "5m"}, "route": {"receiver": "r0", "group_by": ["alertname"]}}
        if self.r.random() < 0.5:
            out["global"]["slack_api_url"] = self.url()
            out["global"]["http_config"] = self.http_config()
        out["receivers"] = [
            {"name": f"r{i}", "webhook_configs": [
                {"url": self.url(), "send_resolved": True, "http_config": self.http_config(), "max_alerts": 0}
                for _ in range(self.r.randint(1, 2))]}
            for i in range(2)]
        if self.r.random() < 0.3:
            shared = self.items()
            headers = {"A": {"secrets": shared}, "B": {"secrets": shared}}
            out["receivers"].append({"name": "shared", "webhook_configs": [
                {"url": self.url(), "http_config": {"http_headers": headers}}]})
        out["inhibit_rules"] = [{"equal": ["alertname"]}]
        return out

    def braces(self, v, depth=0):
        if isinstance(v, dict):
            w = {k: self.braces(x, depth + 1) for k, x in v.items()}
            return _Braces(w) if depth and self.r.random() < 0.3 else w
        if isinstance(v, list):
            return [self.braces(x, depth + 1) for x in v]
        return v

    def text(self):
        config = self.config()
        flow = self.r.choice([False, False, False, None, None])
        if self.r.random() < 0.35:
            config = self.braces(config)
        text = yaml.dump(config, Dumper=_Dumper, default_flow_style=flow, width=self.r.choice([30, 80, 1000]),
                         sort_keys=False, indent=self.r.choice([2, 4]))
        if self.r.random() < 0.2:
            text = text.replace("\n", "\r\n")
        if self.r.random() < 0.2:
            lines = text.split("\n")
            for _ in range(3):
                lines.insert(self.r.randrange(1, len(lines)), " " * self.r.choice([0, 2, 8]) + "# note")
            noted = "\n".join(lines)
            try:
                if yaml.safe_load(noted) == yaml.safe_load(text):
                    text = noted
            except yaml.YAMLError:
                pass
        return text


def _left(out, n):
    return [i for i in range(1, n + 1) if f"SEC{i}Q" in out or f"Z{i}END" in out]


@pytest.mark.parametrize("seed", range(8))
def test_written_configs_lose_their_secrets_and_nothing_else(seed):
    for k in range(150):
        g = _Written(seed * 1000 + k)
        text = g.text()
        out, _ = redact.redact_text(text, redact.Options())
        assert not _left(out, g.n), (_left(out, g.n), text, out)
        try:
            _same(yaml.safe_load(text), yaml.safe_load(out), "")
        except (AssertionError, yaml.YAMLError) as e:
            raise AssertionError(f"{e}\n--- input\n{text}--- output\n{out}") from None
        assert redact.redact_text(out, redact.Options())[0] == out, (text, out)


@pytest.mark.parametrize("seed", range(4))
def test_cut_configs_keep_no_header_secret(seed):
    r = random.Random(seed)
    for k in range(150):
        g = _Written(seed * 1000 + k)
        text = g.text()
        cut = text[:r.randrange(len(text))]
        if "receivers:" not in cut or "_configs:" not in cut:
            continue  # the rule does not open
        out, _ = redact.redact_text(cut, redact.Options())
        # a value cut inside a URL is another rule's
        urls = [u for u in range(1, g.n + 1) if f"url: SEC{u}Q" in cut or f"url: 'SEC{u}Q" in cut
                or f'url: "SEC{u}Q' in cut]
        assert not [i for i in _left(out, g.n) if i not in urls], (cut, out)


def test_generated_configs_take_time_about_as_their_length():
    def seconds(receivers):
        text = _Gen(1).config(receivers)
        t0 = time.perf_counter()
        redact.redact_text(text, redact.Options())
        return len(text), time.perf_counter() - t0

    small_len, small = seconds(400)
    big_len, big = seconds(3200)
    assert big_len > 1_000_000, big_len
    assert big < 3 * small * big_len / small_len + 1, (small_len, small, big_len, big)
