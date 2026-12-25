"""Stand-in for the CloudWatch exporter on kind: serves made-up series under the names and labels YACE v0.69.0
builds (read from its code), so AWS dashboards and the connection check can be tried without an AWS account.
No AWS call is made. Run by scripts/kind-aws-metrics.sh."""

import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODES = ("yace", "yace_quiet", "yace_noiam", "cloudwatch_exporter", "off")
PERIOD = 300

ACCOUNT_A = ("111111111111", "us-east-1")
ACCOUNT_B = ("222222222222", "eu-west-1")


def arn(service, account, resource):
    return "arn:aws:%s:%s:%s:%s" % (service, account[1], account[0], resource)


def resource(service, account, path, dimensions, name_tag=None):
    tags = {"Environment": "demo"}
    if name_tag:
        tags["Name"] = name_tag
    return {"arn": arn(service, account, path), "account": account, "dimensions": dimensions, "tags": tags}


def load_balancer(account, kind, name, ident, name_tag=None):
    short = "%s/%s/%s" % (kind, name, ident)
    return resource("elasticloadbalancing", account, "loadbalancer/" + short, {"LoadBalancer": short}, name_tag)


def target_group(lb, name, ident, name_tag):
    short = "targetgroup/%s/%s" % (name, ident)
    dimensions = {"TargetGroup": short, "LoadBalancer": lb["dimensions"]["LoadBalancer"]}
    return resource("elasticloadbalancing", lb["account"], short, dimensions, name_tag)


def nat(account, ident, name_tag=None, zone=None):
    dimensions = {"NatGatewayId": ident}
    if zone:
        dimensions["AvailabilityZone"] = zone
    return resource("ec2", account, "natgateway/" + ident, dimensions, name_tag)


def database(account, ident, name_tag=None):
    return resource("rds", account, "db:" + ident, {"DBInstanceIdentifier": ident}, name_tag)


ALBS = [
    load_balancer(ACCOUNT_A, "app", "shop-web", "50dc6c495c0c9188", "shop-web"),
    load_balancer(ACCOUNT_B, "app", "internal-api", "7a1f0c2b9d3e4f55"),
]
# a target group series carries the target group's tags, not the load balancer's
ALB_TARGETS = [
    target_group(ALBS[0], "shop-web-tg", "73e2d6bc24d8a067", "shop-web-targets"),
    target_group(ALBS[1], "internal-api-tg", "0f9a8b7c6d5e4f31", "internal-api-targets"),
]
NLBS = [
    load_balancer(ACCOUNT_A, "net", "edge-tcp", "9c1d2e3f4a5b6c7d", "edge-tcp"),
    load_balancer(ACCOUNT_B, "net", "ingest", "1b2c3d4e5f6a7b8c"),
]
NLB_TARGETS = [
    target_group(NLBS[0], "edge-tcp-tg", "2a3b4c5d6e7f8091", "edge-tcp-targets"),
    target_group(NLBS[1], "ingest-tg", "8f7e6d5c4b3a2910", "ingest-targets"),
]
NATS = [
    nat(ACCOUNT_A, "nat-0a1b2c3d4e5f60718", "egress-zonal"),
    nat(ACCOUNT_B, "nat-0b2c3d4e5f6071829"),
    # a regional NAT gateway also reports by availability zone
    nat(ACCOUNT_A, "nat-0c3d4e5f607182930", "egress-regional", "us-east-1a"),
    nat(ACCOUNT_A, "nat-0c3d4e5f607182930", "egress-regional", "us-east-1b"),
]
DATABASES = [
    database(ACCOUNT_A, "orders-db", "orders"),
    database(ACCOUNT_B, "reports-db"),
]

# (metric, base value); a name in QUIET is one a working setup can lack
ALB_METRICS = [
    ("request_count_sum", 12000),
    ("httpcode_target_5_xx_count_sum", 7),
    ("httpcode_elb_5_xx_count_sum", 3),
    ("target_response_time_average", 0.12),
    ("active_connection_count_sum", 450),
]
ALB_TARGET_METRICS = [
    ("healthy_host_count_minimum", 3),
    ("un_healthy_host_count_minimum", 0),
    ("un_healthy_host_count_maximum", 0),
]
NLB_METRICS = [
    ("active_flow_count_average", 220),
    ("new_flow_count_sum", 5400),
    ("processed_bytes_sum", 734000000),
    ("tcp_target_reset_count_sum", 4),
]
NLB_TARGET_METRICS = ALB_TARGET_METRICS
NAT_METRICS = [
    ("bytes_out_to_destination_sum", 912000000),
    ("bytes_in_from_destination_sum", 2310000000),
    ("active_connection_count_maximum", 640),
    ("error_port_allocation_sum", 1),
    ("packets_drop_count_sum", 2),
]
RDS_METRICS = [
    ("cpuutilization_average", 34),
    ("database_connections_average", 58),
    ("freeable_memory_average", 3200000000),
    ("free_storage_space_minimum", 81000000000),
    ("read_latency_average", 0.002),
    ("write_latency_average", 0.004),
]
QUIET = {
    "aws_applicationelb_httpcode_target_5_xx_count_sum",
    "aws_applicationelb_httpcode_elb_5_xx_count_sum",
    "aws_applicationelb_target_response_time_average",
    "aws_applicationelb_active_connection_count_sum",
    "aws_natgateway_error_port_allocation_sum",
    "aws_natgateway_packets_drop_count_sum",
    "aws_rds_free_storage_space_minimum",
    "yace_cloudwatch_request_errors",
}

# (namespace prefix, resources with their metrics); the first resource list of each also feeds _info
SERVICES = [
    ("aws_applicationelb", [(ALBS, ALB_METRICS), (ALB_TARGETS, ALB_TARGET_METRICS)]),
    ("aws_networkelb", [(NLBS, NLB_METRICS), (NLB_TARGETS, NLB_TARGET_METRICS)]),
    ("aws_natgateway", [(NATS, NAT_METRICS)]),
    ("aws_rds", [(DATABASES, RDS_METRICS)]),
]


def wobble(base, index, now):
    """A value that changes once per period, as a CloudWatch period does."""
    value = base * (1 + ((int(now // PERIOD) + index) % 7) / 20.0)
    return int(round(value)) if isinstance(base, int) else round(value, 6)


def cloudwatch_series(now):
    for prefix, groups in SERVICES:
        for resources, metrics in groups:
            for metric, base in metrics:
                for index, item in enumerate(resources):
                    labels = {"name": item["arn"], "account_id": item["account"][0], "region": item["account"][1]}
                    for key, value in item["dimensions"].items():
                        labels["dimension_" + key] = value
                    if "Name" in item["tags"]:
                        labels["tag_Name"] = item["tags"]["Name"]
                    yield "%s_%s" % (prefix, metric), "gauge", labels, wobble(base, index, now)
        seen = set()
        for resources, _ in groups:
            for item in resources:
                if item["arn"] in seen:
                    continue
                seen.add(item["arn"])
                labels = {"name": item["arn"]}
                for key, value in item["tags"].items():
                    labels["tag_" + key] = value
                yield prefix + "_info", "gauge", labels, 0


def yace_series(mode, elapsed):
    tagging = "yace_cloudwatch_resourcegrouptaggingapi_requests_total"
    if mode == "yace_noiam":
        yield tagging, "counter", {}, 0
        return
    yield tagging, "counter", {}, 8 + int(elapsed / 30)
    for api, base in (("GetMetricData", 4), ("ListMetrics", 18)):
        yield "yace_cloudwatch_requests_total", "counter", {"api_name": api}, base + int(elapsed / 15)
    for account, _ in (ACCOUNT_A, ACCOUNT_B):
        billable = "yace_cloudwatch_getmetricdata_metrics_billable_requests_total"
        yield billable, "counter", {"account_id": account}, 40 + int(elapsed / 4)
    # one old error: the series exists and does not grow
    yield "yace_cloudwatch_request_errors", "counter", {"api_name": "ListMetrics"}, 1


def cloudwatch_exporter_series(elapsed):
    for action, base in (("GetMetricStatistics", 30), ("ListMetrics", 6)):
        labels = {"action": action, "namespace": "AWS/ELB"}
        yield "cloudwatch_requests_total", "counter", labels, base + int(elapsed / 10)


def series(mode, now, elapsed):
    if mode == "off":
        return []
    if mode == "cloudwatch_exporter":
        return list(cloudwatch_exporter_series(elapsed))
    if mode == "yace_noiam":
        return list(yace_series(mode, elapsed))
    everything = list(cloudwatch_series(now)) + list(yace_series(mode, elapsed))
    if mode == "yace_quiet":
        return [row for row in everything if row[0] not in QUIET]
    return everything


def escape(value):
    return value.replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


def exposition(rows):
    families = {}
    for name, kind, labels, value in rows:
        families.setdefault((name, kind), []).append((labels, value))
    lines = []
    for (name, kind), samples in families.items():
        lines.append("# HELP %s Stand-in series." % name)
        lines.append("# TYPE %s %s" % (name, kind))
        for labels, value in samples:
            inner = ",".join('%s="%s"' % (key, escape(labels[key])) for key in sorted(labels))
            lines.append("%s%s %s" % (name, "{%s}" % inner if inner else "", value))
    return "".join(line + "\n" for line in lines)


def main():
    mode = os.environ.get("MODE") or "yace"
    if mode not in MODES:
        sys.exit("unknown MODE %r: want %s" % (mode, "|".join(MODES)))
    started = time.time()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/metrics":
                now = time.time()
                body = exposition(series(mode, now, now - started))
            elif path == "/healthz":
                body = "ok\n"
            else:
                self.send_error(404)
                return
            raw = body.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *args):
            pass

    host = os.environ.get("LISTEN_HOST", "0.0.0.0")
    server = ThreadingHTTPServer((host, int(os.environ.get("LISTEN_PORT", "5000"))), Handler)
    print("MODE=%s listening on %s:%d" % (mode, host, server.server_address[1]), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
