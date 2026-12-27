# A stand-in Parca for profiles-flame-standin.spec.ts: the four reads of Parca's HTTP API the console makes, with one
# profile type, one pod's flame chart (two thread lanes) and one small flame graph. It prints each request's path and
# query, which the spec reads back from the pod's log.
import base64
import datetime
import json
import struct
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# an Arrow IPC stream of the flame chart's columns; every timestamp is BASE plus the row's offset from the range start
BASE = 0x5A5A000000000000
OFFSETS = (0, 2_000_000_000, 3_000_000_000, 4_000_000_000)
RECORD = base64.b64decode("/////ygCAAAUAAAAAAAAAAAACgAMAAoACQAEAAoAAAAIAAAAAAEEAFD///8EAAAABwAAAMwBAACAAQAASAEAABABAADMAAAAeAAAAAQAAACg////PAAAABgAAAA4AAAAAAAEATQAAAAIABQACAAEAAgAAAAQAAAAAQAAAAAAAAAAAAAAtP7//wAAAAEgAAAAAAAAAHz+//8QAAAAbGFiZWxzLnRocmVhZF9pZAAAAAAQABgAFAATABIADAAIAAQAEAAAADAAAAAYAAAALAAAAAAABAEoAAAACAAIAAAABAAIAAAABAAAABj///8AAAABIAAAAAAAAADg/v//DQAAAGZ1bmN0aW9uX25hbWUAAAAg////EAAAABgAAAAAAAIBGAAAAAAAAAAAAAYACAAEAAYAAABAAAAAEAAAAGxvY2F0aW9uX2FkZHJlc3MAAAAAYP///xAAAAAQAAAAAAACARQAAAAAAAAAmP///wAAAAFAAAAACQAAAHRpbWVzdGFtcAAAAJT///8QAAAAEAAAAAAAAgEUAAAAAAAAAMz///8AAAABQAAAAAoAAABjdW11bGF0aXZlAADI////EAAAABgAAAAAAAIBHAAAAAAAAAAIAAwACAAHAAgAAAAAAAABIAAAAAYAAABwYXJlbnQAABAAFAAQAA8ADgAIAAAABAAQAAAAEAAAABQAAAAAAAYBEAAAAAAAAAAEAAQABAAAAAsAAABsYWJlbHNfb25seQD/////qAAAABQAAAAAAAAADAAUABIAEQAMAAQADAAAADgAAAAAAAAAEAAAAAACBAAIAAoAAAAEAAgAAAAQAAAAAAAKABgADAAIAAQACgAAABQAAABIAAAAAwAAAAAAAAAAAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAkAAAAAAAAAAAAAAABAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAMAAAAGAAAACQAAABzdGFuZGluLm1haW5zdGFuZGluLndvcmtzdGFuZGluLmlkbGUAAAAA/////7AAAAAUAAAAAAAAAAwAFAASABEADAAEAAwAAAAYAAAAAAAAABAAAAAAAgQACAASAAgABAAIAAAAGAAAAAEAAAAAAAAAAAAKABgADAAIAAQACgAAABQAAABIAAAAAgAAAAAAAAAAAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAAAAAAAEAAAAAAAAAAEAAAAAAAAAAAAAAABAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAACAAAABAAAAAAAAAAxMTIyAAAAAP////+oAQAAFAAAAAAAAAAMABYAFAATAAwABAAMAAAAKAEAAAAAAAAUAAAAAAAAAwQACgAYAAwACAAEAAoAAAAUAAAA+AAAAAcAAAAAAAAAAAAAAA4AAAAAAAAAAAAAAAQAAAAAAAAACAAAAAAAAAABAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAABwAAAAAAAAAMAAAAAAAAAAAAAAAAAAAADAAAAAAAAAAOAAAAAAAAABoAAAAAAAAAAAAAAAAAAAAaAAAAAAAAAA4AAAAAAAAAKAAAAAAAAAAAAAAAAAAAACgAAAAAAAAADgAAAAAAAAA2AAAAAAAAAAEAAAAAAAAAOAAAAAAAAAAHAAAAAAAAAAAAQAAAAAAAAQAAAAAAAAACAEAAAAAAAAcAAAAAAAAAAAAAAAHAAAABwAAAAAAAAABAAAAAAAAAAcAAAAAAAAAAAAAAAAAAAAHAAAAAAAAAAAAAAAAAAAABwAAAAAAAAAAAAAAAAAAAAcAAAAAAAAAAAAAAAAAAAAHAAAAAAAAAAMAAAAAAAAABwAAAAAAAAAFAAAAAAAAAH4AAAAAAAAAIgAAAAAAAAD/////AAAAAAEAAAACAAAAAQAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAgB0sBAAAAACA8PoCAAAAAABaYgIAAAAAAC0xAQAAAACAlpgAAAAAAICWmAAAAAAAAAAAAAAAWloAAAAAAABaWgCUNXcAAFpaAJQ1dwAAWloAKGvuAABaWgAAAAAAAFpaAF7QsgAAWlr/AAAAAAAAAP8AAAAAAAAA/wAAAAAAAAD/AAAAAAAAAP8AAAAAAAAA/wAAAAAAAAD/AAAAAAAAAFwAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAgAAAAAAAAAiAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAA/////wAAAAA=")


def nanos(text):
    text = text.replace("Z", "+00:00")
    head, _, rest = text.partition(".")
    fraction = ""
    if rest:
        digits = rest[: len(rest) - len(rest.lstrip("0123456789"))]
        fraction, head = digits, head + rest[len(digits):]
    whole = int(datetime.datetime.fromisoformat(head).timestamp())
    return whole * 1_000_000_000 + int((fraction + "000000000")[:9])


def record(start):
    out = RECORD
    for offset in OFFSETS:
        out = out.replace(struct.pack("<q", BASE + offset), struct.pack("<q", start + offset))
    return base64.b64encode(out).decode()


def answer(path, q):
    if path.endswith("/types"):
        return {"types": [{"name": "parca_agent", "sampleType": "samples", "sampleUnit": "count", "periodType": "cpu", "periodUnit": "nanoseconds", "delta": True}]}
    if path.endswith("/labels"):
        return {"labelNames": ["comm", "pod"]}
    if path.endswith("/query_range"):
        return {"series": [{"labelset": {"labels": [{"name": "comm", "value": "standin"}]}, "samples": [{"value": "100"}], "sampleType": {"unit": "count"}}]}
    if q.get("report_type") == ["REPORT_TYPE_FLAMECHART"]:
        return {"flamegraphArrow": {"record": record(nanos(q["merge.start"][0])), "unit": "nanoseconds", "trimmed": "0"}, "total": "80000000"}
    return {"flamegraph": {"root": {"cumulative": "100", "children": [{"meta": {"locationIndex": 1, "lineIndex": 0}, "cumulative": "100"}]},
                           "stringTable": ["", "standin.main"], "locations": [{"address": "1", "lines": [{"functionIndex": 1}]}],
                           "function": [{"nameStringIndex": 1}], "unit": "nanoseconds"}, "total": "100"}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        q = urllib.parse.parse_qs(url.query)
        print(json.dumps({"path": url.path, "query": q}), flush=True)
        body = json.dumps(answer(url.path, q)).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


ThreadingHTTPServer(("", 7070), Handler).serve_forever()
