"""Every metric the AWS dashboard templates read is served by the kind stand-in in its default mode, so a template
does not read as "no data" on kind because the stand-in lags behind it.

  python3 -I scripts/test_kind_aws_metrics.py
"""
import importlib.util
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATES = ROOT / "services/dashboards-service-go/internal/templates/files"


def main():
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("server", ROOT / "scripts/kind-aws-metrics/server.py")
    server = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(server)
    served = {row[0] for row in server.series("yace", 0, 600)}

    files = sorted(TEMPLATES.glob("aws-*.json"))
    assert len(files) == 5, files
    missing = []
    for path in files:
        dashboard = json.loads(path.read_text())["dashboard"]["spec"]
        reads = [q["expr"] for p in dashboard["panels"].values() for q in p["queries"]]
        reads += [v["query"]["expr"] for v in dashboard["variables"] if v["kind"] == "query"]
        names = set(re.findall(r"\b(?:aws|yace)_[a-z0-9_]+", " ".join(reads)))
        assert names, path.name
        missing += ["%s: %s" % (path.name, n) for n in sorted(names - served)]
    if missing:
        sys.exit("the stand-in does not serve:\n" + "\n".join(missing))
    print("ok: the stand-in serves what the %d AWS templates read" % len(files))


if __name__ == "__main__":
    main()
