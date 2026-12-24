package main

import (
	"fmt"
	"strings"
	"testing"
)

// A list cut at the output limit is no longer JSON and is masked as text, at whatever byte the cut fell.
func TestACutJSONListIsMaskedAsText(t *testing.T) {
	const item = `        {
            "apiVersion": "v1",
            "data": {
                "alertmanager.yml": "receivers:\n- name: a\n  webhook_configs:\n  - url: https://hook.fake.test/zzq-hook\nroute:\n  receiver: a\n",
                "application.yml": "host: db\npassword: zzq-file\n",
                "crlf.yml": "host: db\r\npassword: zzq-crlf\r\n"
            },
            "kind": "ConfigMap",
            "spec": {
                "env": [
                    {
                        "name": "DB_PASSWORD",
                        "value": "zzq-env"
                    }
                ]
            }
        },
`
	list := []byte("{\n    \"apiVersion\": \"v1\",\n    \"items\": [\n" + strings.Repeat(item, 3))
	limit := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = limit })
	left := map[string]int{}
	for cut := len(list) - len(item); cut < len(list); cut++ {
		outputMaxBytes = cut
		out, _ := redactToolOutput(capOutput(list))
		if !strings.Contains(out, truncatedMarkerLead) {
			t.Fatalf("cut at %d: the marker is gone", cut)
		}
		if i := strings.Index(out, "zzq"); i >= 0 {
			at := out[max(i-60, 0):min(i+12, len(out))]
			left[fmt.Sprintf("%q", at)]++
		}
	}
	for at, n := range left {
		t.Errorf("%d cuts leave %s", n, at)
	}
}
