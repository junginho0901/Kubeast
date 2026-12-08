package cluster

import "testing"

// A change to any of the trace store columns changes how k8s-service reaches the cluster's store, so it sets a
// new config_version; a display-name change does not.
func TestTraceStoreColumnsChangeTheConnection(t *testing.T) {
	s := "x"
	for name, p := range map[string]MetaPatch{
		"url":     {TraceStoreURL: &s},
		"service": {TraceStoreService: &s},
		"auth":    {TraceStoreAuthSecretName: &s},
		"tenant":  {TraceStoreTenant: &s},
		"value":   {TraceStoreClusterValue: &s},
	} {
		if !p.changesConnection() {
			t.Errorf("%s: does not change the connection", name)
		}
	}
	if (MetaPatch{DisplayName: &s}).changesConnection() {
		t.Error("a display name changes the connection")
	}
}
