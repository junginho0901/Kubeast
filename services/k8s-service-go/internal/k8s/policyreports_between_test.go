package k8s

import (
	"context"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// trivyScoped is a PolicyReport as trivy-operator-polr-adapter writes it from a Trivy report: scoped to the Trivy
// report's owner, a Deployment's pod's ReplicaSet or a CronJob's pod's Job.
func trivyScoped(name, apiVersion, kind, owner, policy, result string) string {
	return `{"apiVersion":"wgpolicyk8s.io/v1alpha2","kind":"PolicyReport","metadata":{"name":"` + name + `","namespace":"shop"},` +
		`"scope":{"apiVersion":"` + apiVersion + `","kind":"` + kind + `","name":"` + owner + `","namespace":"shop"},` +
		`"results":[{"policy":"` + policy + `","result":"` + result + `","source":"Trivy ConfigAudit","severity":"high"}]}`
}

func podOwnedBy(name, apiVersion, kind, owner string) string {
	return `{"metadata":{"name":"` + name + `","namespace":"shop","ownerReferences":[{"apiVersion":"` + apiVersion + `","kind":"` + kind + `","name":"` + owner + `","controller":true}]},"spec":{"containers":[{"name":"c"}]}}`
}

func betweenFake(t *testing.T) (*Service, *prServer) {
	t.Helper()
	s, ps := policyReportFake(t, map[string]func(http.ResponseWriter){
		"/apis/wgpolicyk8s.io/v1alpha2/namespaces/shop/policyreports": reportList("PolicyReportList",
			trivyScoped("rs-web-1", "apps/v1", "ReplicaSet", "web-1", "KSV001", "warn"),
			trivyScoped("rs-web-0", "apps/v1", "ReplicaSet", "web-0", "KSV000", "warn"),
			trivyScoped("rs-api-1", "apps/v1", "ReplicaSet", "api-1", "KSV002", "warn"),
			trivyScoped("job-nightly-1", "batch/v1", "Job", "nightly-1", "KSV003", "fail"),
			trivyScoped("deploy-web", "apps/v1", "Deployment", "web", "need-limits", "fail"),
			trivyScoped("ss-db", "apps/v1", "StatefulSet", "db", "KSV004", "warn"),
		),
		"/apis/apps/v1/namespaces/shop/replicasets": func(w http.ResponseWriter) {
			_, _ = w.Write([]byte(`{"apiVersion":"apps/v1","kind":"ReplicaSetList","metadata":{},"items":[` +
				`{"metadata":{"name":"web-1","namespace":"shop","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web","controller":true}]},"spec":{"selector":{}}},` +
				`{"metadata":{"name":"web-0","namespace":"shop","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web","controller":true}]},"spec":{"selector":{}}},` +
				`{"metadata":{"name":"api-1","namespace":"shop","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"api","controller":true}]},"spec":{"selector":{}}}]}`))
		},
		"/apis/batch/v1/namespaces/shop/jobs": func(w http.ResponseWriter) {
			_, _ = w.Write([]byte(`{"apiVersion":"batch/v1","kind":"JobList","metadata":{},"items":[` +
				`{"metadata":{"name":"nightly-1","namespace":"shop","ownerReferences":[{"apiVersion":"batch/v1","kind":"CronJob","name":"nightly","controller":true}]}}]}`))
		},
		"/api/v1/namespaces/shop/pods": func(w http.ResponseWriter) {
			_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[` + strings.Join([]string{
				podOwnedBy("web-1-a", "apps/v1", "ReplicaSet", "web-1"),
				podOwnedBy("api-1-a", "apps/v1", "ReplicaSet", "api-1"),
				podOwnedBy("nightly-1-a", "batch/v1", "Job", "nightly-1"),
				podOwnedBy("db-0", "apps/v1", "StatefulSet", "db"),
			}, ",") + `]}`))
		},
	})
	withPolicyDiscovery(s)
	return s, ps
}

// A Deployment's drawer holds the rows about the ReplicaSet its running pods belong to, as the Trivy Operator adapter
// scopes them, and a CronJob's those about its running pods' Job; a ReplicaSet with no running pod (web-0, before the
// rollout), another workload's ReplicaSet and the other kinds stay out.
func TestPolicyReportsForResource_RowsOfTheReplicaSetOrJobBetween(t *testing.T) {
	s, ps := betweenFake(t)
	for _, c := range []struct {
		kind, name, apiVersion string
		want                   []string
	}{
		{"Deployment", "web", "apps/v1", []string{"fail:shop/Deployment/web/need-limits", "warn:shop/ReplicaSet/web-1/KSV001"}},
		{"Deployment", "api", "apps/v1", []string{"warn:shop/ReplicaSet/api-1/KSV002"}},
		{"CronJob", "nightly", "batch/v1", []string{"fail:shop/Job/nightly-1/KSV003"}},
		{"ReplicaSet", "web-1", "apps/v1", []string{"warn:shop/ReplicaSet/web-1/KSV001"}},
		{"Job", "nightly-1", "batch/v1", []string{"fail:shop/Job/nightly-1/KSV003"}},
		{"StatefulSet", "db", "apps/v1", []string{"warn:shop/StatefulSet/db/KSV004"}},
	} {
		res, err := s.PolicyReportsForResource(context.Background(), "shop", c.kind, c.name, c.apiVersion, false)
		if err != nil {
			t.Fatalf("%s/%s: %v", c.kind, c.name, err)
		}
		if got := rowWords(res); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s/%s rows %v, want %v", c.kind, c.name, got, c.want)
		}
	}
	// the names come from the lists the drawer read before: no ReplicaSet or Job is asked for by name
	if n := ps.count("/replicasets/") + ps.count("/jobs/"); n != 0 {
		t.Errorf("%d reads of one ReplicaSet or Job, want none", n)
	}
}

// A row naming a ReplicaSet of the same name in another API group is not the pods' ReplicaSet.
func TestPolicyReportsForResource_BetweenKeepsTheAPIGroup(t *testing.T) {
	s, _ := policyReportFake(t, map[string]func(http.ResponseWriter){
		"/apis/wgpolicyk8s.io/v1alpha2/namespaces/shop/policyreports": reportList("PolicyReportList",
			trivyScoped("rs-web-1", "apps/v1", "ReplicaSet", "web-1", "KSV001", "warn"),
			trivyScoped("other-web-1", "example.com/v1", "ReplicaSet", "web-1", "KSV009", "warn"),
		),
		"/apis/apps/v1/namespaces/shop/replicasets": func(w http.ResponseWriter) {
			_, _ = w.Write([]byte(`{"apiVersion":"apps/v1","kind":"ReplicaSetList","metadata":{},"items":[{"metadata":{"name":"web-1","namespace":"shop","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web","controller":true}]},"spec":{"selector":{}}}]}`))
		},
		"/apis/batch/v1/namespaces/shop/jobs": func(w http.ResponseWriter) {
			_, _ = w.Write([]byte(`{"apiVersion":"batch/v1","kind":"JobList","metadata":{},"items":[]}`))
		},
		"/api/v1/namespaces/shop/pods": func(w http.ResponseWriter) {
			_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[` + podOwnedBy("web-1-a", "apps/v1", "ReplicaSet", "web-1") + `]}`))
		},
	})
	withPolicyDiscovery(s)
	res, err := s.PolicyReportsForResource(context.Background(), "shop", "Deployment", "web", "apps/v1", false)
	if err != nil {
		t.Fatal(err)
	}
	if got := rowWords(res); !reflect.DeepEqual(got, []string{"warn:shop/ReplicaSet/web-1/KSV001"}) {
		t.Errorf("rows %v, want the apps/v1 ReplicaSet's only", got)
	}
}
