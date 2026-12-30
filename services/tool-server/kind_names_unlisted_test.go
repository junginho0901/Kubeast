package main

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// A CRD may name its singular apart from its kind, and kubectl api-resources prints no singular: the cluster-wide type
// here is widgets (singular gizmo, short wg) of example.com. Another group has a namespaced kind Gizmo.
func scopedKindList(namespaced string) string {
	return "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n" +
		"widgets wg example.com/v1 " + namespaced + " Widget\n" +
		"gizmoes other.example.org/v1 true Gizmo\n"
}

func scopedRig(t *testing.T, table string, fail error) *[][]string {
	t.Helper()
	apiResourcesCache = map[string]apiResourcesEntry{}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	return fakeKubectl(t, func(args []string) (string, error) {
		if slices.Contains(args, "api-resources") {
			return table, fail
		}
		return "done\n", nil
	})
}

func TestEveryObjectOfATypeTheClusterDoesNotListIsNotDeleted(t *testing.T) {
	// the words the list names the type by, and words it cannot know it by
	listed := []string{"widgets", "widget", "wg", "widgets.example.com", "widget.example.com", "wg.example.com",
		"widgets.v1.example.com", "Widgets.Example.com"}
	unlisted := []string{"gizmo.example.com", "gizmo.v1.example.com", "widgets.example", "widgets.v2.example.com", "gizmos.example.com"}
	for _, namespaced := range []string{"false", "true"} {
		for _, word := range append(slices.Clone(listed), unlisted...) {
			for _, namespace := range []string{"shop", ""} {
				for _, all := range []bool{true, false} {
					calls := scopedRig(t, scopedKindList(namespaced), nil)
					args := map[string]interface{}{"resource_type": word, "namespace": namespace}
					if all {
						args["all"] = true
					} else {
						args["resource_name"] = "x"
					}
					out, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(), args, http.Header{})
					deleted := slices.ContainsFunc(*calls, func(c []string) bool { return slices.Contains(c, "delete") })
					known := slices.Contains(listed, word)
					var want bool
					switch {
					case !known && !strings.Contains(word, "."): // a bare word the list does not hold
						want = false
					case !known: // kubectl would read the word by its own rules, one object or every one
						want = false
					case !all:
						want = true
					default: // every object: not of a cluster-wide type beside a namespace
						want = namespaced == "true" || namespace == ""
					}
					if deleted != want {
						t.Errorf("namespaced=%s %s all=%v in %q: deleted %v, want %v (%q, %v)", namespaced, word, all, namespace, deleted, want, out, err)
					}
				}
			}
		}
	}
}

// A bare word goes by the whole name of the one kind the list holds it for, which is not the type of that singular.
func TestABareWordOfEveryObjectGoesByTheListedType(t *testing.T) {
	for _, namespace := range []string{"shop", ""} {
		calls := scopedRig(t, scopedKindList("false"), nil)
		if _, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "gizmo", "namespace": namespace, "all": true}, http.Header{}); err != nil {
			t.Fatal(err)
		}
		if last := (*calls)[len(*calls)-1]; !slices.Contains(last, "gizmoes.v1.other.example.org") {
			t.Fatalf("kubectl %v", last)
		}
	}
}

// While the list cannot be read at all, what every object of a custom type covers is not known. While another group does
// not answer, a type named with its group is the row read; one the rows lack is not.
func TestEveryObjectOfATypeWhileTheListCannotBeReadWhole(t *testing.T) {
	for _, printed := range []string{brokenKindList, "error: the server is currently unable to handle the request\n"} {
		for _, word := range []string{"widgets.example.com", "gizmo.example.com"} {
			for _, namespace := range []string{"shop", ""} {
				calls := scopedRig(t, printed, errors.New("exit status 1"))
				_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
					map[string]interface{}{"resource_type": word, "namespace": namespace, "all": true}, http.Header{})
				runs := printed == brokenKindList && word == "widgets.example.com"
				if runs != wrote(*calls) || runs != (err == nil) || (!runs && !strings.Contains(err.Error(), "nothing was deleted")) {
					t.Errorf("%s in %q: %v, kubectl %v", word, namespace, err, *calls)
				}
			}
		}
	}
}

// A kind made since the list was kept is read anew rather than refused.
func TestEveryObjectOfAKindMadeSinceTheListWasKept(t *testing.T) {
	table := "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n"
	calls := scopedRig(t, "", nil)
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
	table = scopedKindList("true")
	_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
		map[string]interface{}{"resource_type": "widgets.example.com", "namespace": "shop", "all": true}, http.Header{})
	if err != nil || !wrote(*calls) {
		t.Fatalf("%v, kubectl %v", err, *calls)
	}
}
