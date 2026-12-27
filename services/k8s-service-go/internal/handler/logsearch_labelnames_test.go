package handler

import (
	"context"
	"reflect"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// features.logSearch.labels is what a screen writes a log query with: the names the asked cluster's store is read with,
// "" where no selector may be written, and no key with the dashboards module off.
func TestFeaturesNameTheLogLabelsOfTheRequestedCluster(t *testing.T) {
	f := newLogSearchFixture(t, lokiAnswers())
	var saved *cluster.LogNames
	unreadable := false
	f.h.logSearch.Names = func(context.Context, string) *cluster.LogNames { return saved }
	f.h.logSearch.NamesUnreadable = func(context.Context, string) bool { return unreadable }
	labelsOf := func() (interface{}, bool) {
		v, ok := f.h.logSearchFeature(cluster.WithID(context.Background(), "self"))["labels"]
		return v, ok
	}
	if v, ok := labelsOf(); ok {
		t.Fatalf("labels with the dashboards module off: %v", v)
	}
	f.h.SetModulesOn("dashboards")
	yes := true
	for _, c := range []struct {
		name       string
		saved      *cluster.LogNames
		unreadable bool
		want       map[string]string
	}{
		{"the install's", nil, false, map[string]string{"namespace": "k8s_namespace_name", "pod": "k8s_pod_name", "container": "k8s_container_name"}},
		{"the cluster's own", &cluster.LogNames{Kind: "loki", Namespace: "namespace", Pod: "pod"}, false, map[string]string{"namespace": "namespace", "pod": "pod", "container": "k8s_container_name"}},
		{"pod in metadata", &cluster.LogNames{Kind: "loki", PodInMetadata: &yes}, false, map[string]string{"namespace": "k8s_namespace_name", "pod": "", "container": "k8s_container_name", "pod_metadata": "k8s_pod_name"}},
		{"settings unreadable", nil, true, map[string]string{"namespace": "", "pod": "", "container": ""}},
	} {
		saved, unreadable = c.saved, c.unreadable
		if got, _ := labelsOf(); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: labels = %v, want %v", c.name, got, c.want)
		}
	}
}

// A cluster whose own store is of the other kind answers that kind's names.
func TestFeaturesNameTheLogLabelsOfTheStoreKind(t *testing.T) {
	f, _, _ := mixedHandler(t, "loki", "victorialogs", 0)
	f.h.SetModulesOn("dashboards")
	got := f.h.logSearchFeature(cluster.WithID(context.Background(), "other"))["labels"]
	want := f.h.logSearch.ConfigOf(context.Background(), "other").Labels
	if want.Namespace == "k8s_namespace_name" || !reflect.DeepEqual(got, map[string]string{"namespace": want.Namespace, "pod": want.Pod, "container": want.Container}) {
		t.Fatalf("labels = %v, want the VictoriaLogs names %+v", got, want)
	}
}
