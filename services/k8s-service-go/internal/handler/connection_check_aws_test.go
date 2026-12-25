package handler

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A check of a cluster whose Prometheus holds no exporter series shows the exporter row off, with nothing to fix.
func TestConnectionCheck_WithoutACloudWatchExporterTheRowIsOff(t *testing.T) {
	h, _ := connectionCheckHandler(t, &fakeAPI{stores: true})
	row := checkRow(decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate)), "aws_exporter")
	if row.ID != "aws_exporter" || row.State != connectioncheck.Off || row.Fix != nil || !strings.HasPrefix(row.Detail, "no CloudWatch") {
		t.Fatalf("%+v", row)
	}
}

func TestEitherSwitchTurnsNamespaceLimitedReadsOn(t *testing.T) {
	for _, c := range []struct {
		console, pool string
		on            bool
	}{{"", "", false}, {"true", "", true}, {"", "true", true}} {
		t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", c.console)
		t.Setenv("QUERY_POOL_NAMESPACE_SCOPE", c.pool)
		if got := namespaceLimitedReadsOn(); got != c.on {
			t.Errorf("console %q, pool %q: %v", c.console, c.pool, got)
		}
	}
}
