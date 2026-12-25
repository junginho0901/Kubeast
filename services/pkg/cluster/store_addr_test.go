package cluster

import "testing"

func TestStoreAddr(t *testing.T) {
	for in, want := range map[string]string{
		"http://Thanos.example.com.":                 "thanos.example.com:80",
		"https://thanos.example.com/select/0":        "thanos.example.com:443",
		"https://thanos.example.com:443/other":       "thanos.example.com:443",
		"http://localhost:9090":                      "loopback:9090",
		"http://[::1]:9090":                          "loopback:9090",
		"http://[2001:db8::1]":                       "[2001:db8::1]:80",
		"http://q.monitoring.svc.cluster.local:9090": "q.monitoring.svc:9090",
		"not an address":                             "",
	} {
		if got := StoreAddr(in); got != want {
			t.Errorf("%q = %q, want %q", in, got, want)
		}
	}
}
