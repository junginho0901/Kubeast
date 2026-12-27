package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// A grace period that cannot be read is refused: dropping it would delete with another one than approved.
func TestAnUnreadableGracePeriodDeletesNothing(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "pod \"w\" deleted\n", nil })
	for _, given := range []interface{}{"30s", 1.5, -5.0, true, ""} {
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "pod", "resource_name": "w", "namespace": "shop", "grace_period": given}, http.Header{})
		if err == nil || !strings.Contains(err.Error(), "grace_period") || len(*calls) != 0 {
			t.Errorf("%#v: %v, kubectl %v", given, err, *calls)
		}
	}
	for _, given := range []interface{}{0.0, "30", nil} {
		*calls = nil
		if _, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "pod", "resource_name": "w", "namespace": "shop", "grace_period": given}, http.Header{}); err != nil || len(*calls) != 1 {
			t.Errorf("%#v: %v, kubectl %v", given, err, *calls)
		}
	}
}
