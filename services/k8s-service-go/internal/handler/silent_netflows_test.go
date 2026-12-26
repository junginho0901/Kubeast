package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netflows"
)

type podsLookup struct {
	calicoLookup
	pods int
	err  error
}

func (l podsLookup) Workloads(context.Context, string) (map[string]netflows.Workload, error) {
	out := map[string]netflows.Workload{}
	for i := range l.pods {
		out[fmt.Sprintf("web-%03d", i)] = netflows.Workload{Kind: "Deployment", Name: "web"}
	}
	return out, l.err
}

// A workload read that could not list its pods, or asked for only the first of them by name, says so.
func TestNetworkFlowsSaysWhichPodsItDidNotAskFor(t *testing.T) {
	for name, c := range map[string]struct {
		look    podsLookup
		unread  bool
		leftOut int
	}{
		"all asked":      {podsLookup{pods: netflows.MaxPods}, false, 0},
		"more than asks": {podsLookup{pods: netflows.MaxPods + 7}, false, 7},
		"not listed":     {podsLookup{err: errors.New("boom")}, true, 0},
	} {
		f := newNetflowsFixture(t, 5)
		f.h.netflowsLook = c.look
		w := f.get("/api/v1/namespaces/demo/networkflows?kind=Deployment&name=web&since=1h", flowReader)
		var res struct {
			PodsUnread  bool `json:"pods_unread"`
			PodsLeftOut int  `json:"pods_left_out"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", name, w.Code, w.Body)
		}
		if res.PodsUnread != c.unread || res.PodsLeftOut != c.leftOut {
			t.Errorf("%s: unread %v left out %d", name, res.PodsUnread, res.PodsLeftOut)
		}
	}
}
