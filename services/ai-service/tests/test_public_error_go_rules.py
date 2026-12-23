"""hide_addresses reads a text as services/pkg/response `Answer` (Go) does, with the same samples (pkg/response/address_test.go)."""
import pytest

from app.services.ai.debug_dump import hide_addresses

# (input, what a caller reads)
SAMPLES = [
    ("unhealthy instances: 10.1.2.3:9095,10.1.2.4:9095", "unhealthy instances: <address>,<address>"),
    ('duplicate series for the match group {instance=\\"10.1.2.3:9100\\"}', 'duplicate series for the match group {instance=\\"<address>\\"}'),
    ('many-to-many matching: {instance="10.1.2.3:9100"}', 'many-to-many matching: {instance="<address>"}'),
    ('addr="10.1.2.3:9095" failed', 'addr="<address>" failed'),
    ('1:12: parse error: unexpected identifier "x" |= ip("10.0.0.0/8") limit: 5000', '1:12: parse error: unexpected identifier "x" |= ip("10.0.0.0/8") limit: 5000'),
    ("See https://grafana.com/docs/mimir/latest/ for upstream http://loki-read:3100/loki/api/v1/query answered 500",
     "See https://grafana.com/docs/mimir/latest/ for upstream <address> answered 500"),
    ("model qwen2.5:72b is not loaded", "model qwen2.5:72b is not loaded"),
    # an address without a port, written as IPv6
    ("peer fe80::1 refused and [2001:db8::5]:9090 too", "peer <address> refused and <address> too"),
    ("peer 2001:db8:0:0:0:0:0:5 refused", "peer <address> refused"),
    # a file position, an image reference and a version are not servers
    ("panic at main.go:120", "panic at main.go:120"),
    ("image reg.example.com:5000/team/app:1.2 not found", "image reg.example.com:5000/team/app:1.2 not found"),
    ("running version 1.2.3.4 of the agent", "running version 1.2.3.4 of the agent"),
    # a documentation link stays without the query that may hold a token
    ("see https://example.com/x?sig=zzz9 for help", "see https://example.com/x?… for help"),
    # a name that follows a dot with no name before it starts there
    ("see .prom.corp.example.com:9090", "see .<address>"),
    ("host:...prom.corp.com:9090", "host:...<address>"),
]


@pytest.mark.parametrize("text,shown", SAMPLES)
def test_a_text_reads_as_go_reads_it(text, shown):
    assert hide_addresses(text) == shown
    assert hide_addresses(shown) == shown
