package main

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// kubectl reads a word by its own rules: the start of a group's name, and a CRD's singular, which the list does not
// print. So a write hands it the <plural>.<version>.<group> of the one row the word names.
const resolveList = "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n" +
	"buckets s3.aws.upbound.io/v1beta1 false Bucket\n" +
	"buckets s3.aws.m.upbound.io/v1beta1 true Bucket\n" +
	"foos clash.example.net/v1 false Foo\n" +
	"gizmoes clash.example.net/v1 true Gizmo\n" +
	"widgets wg example.com/v1 true Widget\n" +
	"widgets other.example.org/v1 false Widget\n" +
	"ones tw example.com/v1 true One\n" +
	"twos tw example.com/v1 true Two\n"

// writtenCall is the words of the last kubectl call that writes, or nil.
func writtenCall(calls [][]string) []string {
	for _, c := range slices.Backward(calls) {
		for _, verb := range []string{"delete", "patch", "label", "annotate", "scale", "rollout"} {
			if len(c) > 0 && c[0] == verb {
				return c
			}
		}
	}
	return nil
}

var everyWriteByName = []struct {
	tool string
	args map[string]interface{}
}{
	{"k8s_delete_resource", nil},
	{"k8s_patch_resource", map[string]interface{}{"patch": `{"a":1}`}},
	{"k8s_annotate_resource", map[string]interface{}{"annotations": map[string]interface{}{"a": "b"}}},
	{"k8s_remove_annotation", map[string]interface{}{"keys": []interface{}{"a"}}},
	{"k8s_label_resource", map[string]interface{}{"labels": map[string]interface{}{"a": "b"}}},
	{"k8s_remove_label", map[string]interface{}{"keys": []interface{}{"a"}}},
	{"k8s_scale", map[string]interface{}{"replicas": 1}},
	{"k8s_rollout", map[string]interface{}{"action": "restart"}},
}

func write(t *testing.T, tool, resourceType, namespace string, all bool, more map[string]interface{}) (string, error, []string) {
	t.Helper()
	calls := scopedRig(t, resolveList, nil)
	args := map[string]interface{}{"resource_type": resourceType, "namespace": namespace}
	for k, v := range more {
		args[k] = v
	}
	if all {
		args["all"] = true
	} else {
		args["resource_name"] = "x"
	}
	out, err := buildToolRegistry()[tool].Handler(context.Background(), args, http.Header{})
	return out, err, writtenCall(*calls)
}

func TestAWordWithAGroupReachesOnlyTheListedTypeItNames(t *testing.T) {
	for _, c := range []struct{ word, given, line string }{
		// the start of a group's name names two clusters' types
		{"buckets.s3.aws", "", ""},
		{"buckets.s3.aws.m.upbound.io", "buckets.v1beta1.s3.aws.m.upbound.io", "type: buckets.s3.aws.m.upbound.io, namespace: shop"},
		// the kind of one type and the singular of another
		{"gizmo.clash.example.net", "gizmoes.v1.clash.example.net", "type: gizmoes.clash.example.net, namespace: shop"},
		{"widget.example.com", "widgets.v1.example.com", "type: widgets.example.com, namespace: shop"},
		{"wg.v1.example.com", "widgets.v1.example.com", "type: widgets.v1.example.com, namespace: shop"},
		{"widgets.v1beta1.example.com", "", ""},
		// two types of one group under one short name
		{"tw.example.com", "", ""},
		// built-in words keep their own whole names, and are not read from the list
		{"deployments.apps", "deployments.apps", ""},
		{"deploy", "deployments.apps", ""},
		{"pods.v1.", "pods.v1.", ""},
		{"cm", "configmaps.v1.", ""},
	} {
		for _, w := range everyWriteByName {
			for _, all := range []bool{false, true} {
				if all && w.tool != "k8s_delete_resource" {
					continue
				}
				out, err, got := write(t, w.tool, c.word, "shop", all, w.args)
				if c.given == "" {
					if err == nil || got != nil {
						t.Errorf("%s %s all=%v ran %v, want a refusal (%q, %v)", w.tool, c.word, all, got, out, err)
					}
					continue
				}
				named := c.given
				if w.tool == "k8s_rollout" {
					named += "/x"
				}
				if err != nil || !slices.Contains(got, named) {
					t.Errorf("%s %s all=%v ran %v, want %s (%v)", w.tool, c.word, all, got, named, err)
				}
				if c.line != "" && !strings.Contains(out, c.line) {
					t.Errorf("%s %s all=%v answered %q, want %q", w.tool, c.word, all, out, c.line)
				}
			}
		}
	}
}

func TestEveryObjectGoesByTheScopeOfTheListedRow(t *testing.T) {
	for _, c := range []struct {
		word, namespace string
		runs            bool
		line            string
	}{
		{"widgets.example.com", "shop", true, "type: widgets.example.com, namespace: shop"},
		{"widgets.other.example.org", "shop", false, ""},
		{"widgets.other.example.org", "", true, "type: widgets.other.example.org, cluster-wide"},
		{"buckets.s3.aws.upbound.io", "shop", false, ""},
		{"foos.clash.example.net", "shop", false, ""},
		{"widgets", "shop", false, ""}, // a kind of two groups
	} {
		out, err, got := write(t, "k8s_delete_resource", c.word, c.namespace, true, nil)
		if (got != nil) != c.runs || (err == nil) != c.runs || !strings.Contains(out, c.line) {
			t.Errorf("%s in %q ran %v (%q, %v), want runs %v", c.word, c.namespace, got, out, err, c.runs)
		}
	}
	// one object of a cluster-wide type is said to be that
	out, err, _ := write(t, "k8s_delete_resource", "foos.clash.example.net", "shop", false, nil)
	if err != nil || !strings.Contains(out, "type: foos.clash.example.net, cluster-wide: the namespace given did not limit it") {
		t.Errorf("%q, %v", out, err)
	}
}

func TestEveryObjectReadsTheListAnewForItsScope(t *testing.T) {
	calls := scopedRig(t, "", nil)
	table := scopedKindList("true")
	kubectlExec = func(_ context.Context, args []string, _ *string) ([]byte, error) {
		*calls = append(*calls, args)
		if slices.Contains(args, "api-resources") {
			return []byte(table), nil
		}
		return []byte("done\n"), nil
	}
	if _, err := apiResources(context.Background(), http.Header{}); err != nil {
		t.Fatal(err)
	}
	table = scopedKindList("false") // made again, cluster-wide
	_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
		map[string]interface{}{"resource_type": "widgets.example.com", "namespace": "shop", "all": true}, http.Header{})
	if err == nil || wrote(*calls) {
		t.Fatalf("%v, kubectl %v", err, *calls)
	}
}

func TestANamedObjectOfATypeWithAGroupGoesByARowOfAnUnfinishedList(t *testing.T) {
	for word, want := range map[string]string{"widget.example.com": "widgets.v1.example.com", "gizmo.example.com": ""} {
		for _, printed := range []string{brokenKindList, "error: the server is currently unable to handle the request\n"} {
			calls := scopedRig(t, printed, errors.New("exit status 1"))
			_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
				map[string]interface{}{"resource_type": word, "resource_name": "x", "namespace": "shop"}, http.Header{})
			got := writtenCall(*calls)
			if runs := want != "" && printed == brokenKindList; runs != (got != nil) || (runs && !slices.Contains(got, want)) || runs != (err == nil) {
				t.Errorf("%s: ran %v (%v), want %q", word, got, err, want)
			}
		}
	}
}

// The types a category's refusal gives can be named together as written: all of a namespace, or all cluster-wide.
func TestTheExampleOfARefusedCategoryRuns(t *testing.T) {
	table := "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n" +
		"gateways gw gateway.networking.k8s.io/v1 true Gateway\n" +
		"httproutes gateway.networking.k8s.io/v1 true HTTPRoute\n" +
		"grpcroutes gateway.networking.k8s.io/v1 true GRPCRoute\n" +
		"gatewayclasses gc gateway.networking.k8s.io/v1 false GatewayClass\n"
	for category, types := range categoryTypes {
		namespace := "shop"
		if category == "api-extensions" {
			namespace = ""
		}
		calls := scopedRig(t, table, nil)
		out, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": types, "namespace": namespace, "all": true}, http.Header{})
		if err != nil || writtenCall(*calls) == nil {
			t.Errorf("%s: %s in %q: %q %v", category, types, namespace, out, err)
		}
	}
}

// One group that does not answer: built-in words go by the table whatever the list says, a type named with its group
// goes by its row, and what may be in the group that is silent is refused with the reason or the names to call with.
func TestEveryObjectWhileAGroupDoesNotAnswer(t *testing.T) {
	const printed = "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n" +
		"widgets example.com/v1 true Widget\n" +
		"error: unable to retrieve the complete list of server APIs: metrics.k8s.io/v1beta1: the server is currently unable to handle the request, silent.example.org/v1: the server is currently unable to handle the request\n"
	for _, c := range []struct{ word, given, said string }{
		{"pods", "pods.v1.", ""}, {"po", "pods.v1.", ""}, {"services", "services.v1.", ""}, {"svc", "services.v1.", ""},
		{"deployments", "deployments.apps", ""}, {"deploy", "deployments.apps", ""}, {"deployments.apps", "deployments.apps", ""},
		{"deployments.v1.apps", "deployments.v1.apps", ""}, {"pods.v1.", "pods.v1.", ""}, {"cm", "configmaps.v1.", ""},
		{"widgets.example.com", "widgets.v1.example.com", ""},
		{"widgets", "", "Call again with the one meant: widgets.example.com"},
		{"gadgets", "", "could not be read"},
		{"widgets.silent.example.org", "", "did not answer"},
		{"widgets.v1.silent.example.org", "", "did not answer"},
		{"widgets.exam", "", "such as widgets.example.com"},
		{"widgets.v2.example.com", "", "such as widgets.example.com"},
	} {
		calls := scopedRig(t, printed, errors.New("exit status 1"))
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": c.word, "namespace": "shop", "all": true}, http.Header{})
		got := writtenCall(*calls)
		if c.given != "" {
			if err != nil || !slices.Contains(got, c.given) {
				t.Errorf("%s ran %v (%v), want %s", c.word, got, err, c.given)
			}
			continue
		}
		if got != nil || err == nil || !strings.Contains(err.Error(), c.said) {
			t.Errorf("%s ran %v (%v), want a refusal saying %q", c.word, got, err, c.said)
		}
	}
}
