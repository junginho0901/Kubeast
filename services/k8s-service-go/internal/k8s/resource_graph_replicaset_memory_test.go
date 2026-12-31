package k8s

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	"k8s.io/apimachinery/pkg/util/json"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// replicaSetListJSON is n ReplicaSets, ten revisions a Deployment, as the API server gives them back: a pod template,
// the Deployment's annotations and managedFields.
func replicaSetListJSON(n int) []byte {
	var b bytes.Buffer
	b.WriteString(`{"apiVersion":"apps/v1","kind":"ReplicaSetList","metadata":{},"items":[`)
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		app, hash := fmt.Sprintf("app-%04d", i/10), fmt.Sprintf("%010d", i)
		lab := fmt.Sprintf(`{"app":%q,"app.kubernetes.io/name":%q,"app.kubernetes.io/instance":%q,"pod-template-hash":%q}`, app, app, app, hash)
		fmt.Fprintf(&b, `{"metadata":{"name":"%s-%s","namespace":"a","uid":"0f8b1c2e-0000-4000-8000-%012d","resourceVersion":"15%05d","generation":1,"creationTimestamp":"2026-12-31T00:00:00Z","labels":%s,`+
			`"annotations":{"deployment.kubernetes.io/desired-replicas":"1","deployment.kubernetes.io/max-replicas":"2","deployment.kubernetes.io/revision":"%d"},`+
			`"ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":%q,"uid":"1f8b1c2e-0000-4000-8000-%012d","controller":true,"blockOwnerDeletion":true}],`+
			`"managedFields":[{"manager":"kube-controller-manager","operation":"Update","apiVersion":"apps/v1","fieldsType":"FieldsV1","fieldsV1":{"f:metadata":{"f:labels":{".":{},"f:app":{},"f:pod-template-hash":{}}},"f:spec":{"f:replicas":{},"f:selector":{},"f:template":{"f:spec":{"f:containers":{}}}}}}]},`+
			`"spec":{"replicas":0,"selector":{"matchLabels":%s},"template":{"metadata":{"labels":%s},"spec":{"containers":[{"name":"app","image":"registry.example/app:1.0","resources":{},"terminationMessagePath":"/dev/termination-log","terminationMessagePolicy":"File","imagePullPolicy":"IfNotPresent"}],"restartPolicy":"Always","terminationGracePeriodSeconds":30,"dnsPolicy":"ClusterFirst","securityContext":{},"schedulerName":"default-scheduler"}}},`+
			`"status":{"replicas":0,"observedGeneration":1}}`, app, hash, i, i, lab, i%10+1, app, i/10, lab, lab)
	}
	b.WriteString(`]}`)
	return b.Bytes()
}

func graphHeap() int64 {
	runtime.GC()
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return int64(m.HeapAlloc)
}

// What the graph holds of the ReplicaSets after its read is a third, at most, of the list held whole.
func TestFetchResourceGraphData_ReplicaSetsHeldShort(t *testing.T) {
	const n = 10_000
	list := replicaSetListJSON(n)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/replicasets") {
			_, _ = w.Write(list)
			return
		}
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	read := func() *rgResources {
		res, err := s.fetchResourceGraphData(context.Background(), []string{"a"})
		if err != nil {
			t.Fatal(err)
		}
		if len(res.replicaSets) != n {
			t.Fatalf("ReplicaSets = %d", len(res.replicaSets))
		}
		return res
	}
	// the first read sets up the client, so it is not counted in either measure
	read()

	base := graphHeap()
	whole := &appsv1.ReplicaSetList{}
	if err := json.Unmarshal(list, whole); err != nil {
		t.Fatal(err)
	}
	wholeHeld := graphHeap() - base
	runtime.KeepAlive(whole)
	whole = nil

	base = graphHeap()
	res := read()
	held := graphHeap() - base
	runtime.KeepAlive(res)
	runtime.KeepAlive(list)

	t.Logf("%d ReplicaSets: held by the graph %.1f MB, whole %.1f MB", n, float64(held)/1e6, float64(wholeHeld)/1e6)
	if held*3 > wholeHeld {
		t.Fatalf("the graph holds %.1f MB of %d ReplicaSets, more than a third of the %.1f MB of the whole list", float64(held)/1e6, n, float64(wholeHeld)/1e6)
	}
}
