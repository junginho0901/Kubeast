package main

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// A failed write of one custom object: the namespace is asked for only where kubectl's words leave it open.
func TestAFailedWriteOfOneCustomObject(t *testing.T) {
	for said, asks := range map[string]bool{
		`Error from server (NotFound): widgets.example.com "w" not found`:           true,
		`Error from server (Forbidden): widgets.example.com "w" is forbidden: no`:   true,
		`Error from server (AlreadyExists): widgets.example.com "w" already exists`: false,
		`Unable to connect to the server: dial tcp: i/o timeout`:                    false,
	} {
		fakeKubectl(t, func([]string) (string, error) { return said, errors.New("exit status 1") })
		listKinds(t, "widgets")
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "widgets", "resource_name": "w"}, http.Header{})
		if err == nil || strings.Contains(err.Error(), "which namespace") != asks || strings.Contains(err.Error(), "may have been") {
			t.Errorf("%q: %v", said, err)
		}
	}
}

// The refusal of a custom object beside a named namespace says which of the three it is.
func TestARefusedManifestSaysWhy(t *testing.T) {
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	const manifest = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: c, namespace: shop}\n---\napiVersion: example.com/v1\nkind: Widget\nmetadata: {name: w}\n"
	const head = "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n"
	for said, want := range map[string]string{
		"Error from server (Forbidden): no": "could not be read",
		head:                                "does not list the kind of Widget w",
		head + "widgets example.com/v1 true Widget\n": "lives in a namespace",
	} {
		apiResourcesCache = map[string]apiResourcesEntry{}
		fakeKubectl(t, func(args []string) (string, error) {
			if slices.Contains(args, "api-resources") && strings.HasPrefix(said, "Error") {
				return said, errors.New("exit status 1")
			}
			return said, nil
		})
		_, err := buildToolRegistry()["k8s_apply_manifest"].Handler(context.Background(), map[string]interface{}{"yaml_content": manifest}, http.Header{})
		if err == nil || !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), "nothing was changed") {
			t.Errorf("%q: %v", said, err)
		}
	}
}
