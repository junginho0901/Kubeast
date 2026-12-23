package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func callOn(t *testing.T, server string) (context.Context, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithTimeout(ctxFor("c1"), 30*time.Second)
	ctx = withKubeconfigPath(ctx, clusterKubeconfig(t, server))
	return auth.WithPayload(ctx, auth.TokenPayload{Email: "a@example.com"}), cancel
}

// describe prints a key's value on a line of its own, away from the name that says what it is.
func TestADescribeReadsMaskedObjects(t *testing.T) {
	secretsMasked(t)
	throughKubectl(t)
	answers := map[string]string{}
	for _, c := range []string{"a", "z"} {
		ctx, cancel := callOn(t, secretCluster(t, c).URL)
		out, err := handleDescribeResource(ctx, map[string]interface{}{"resource_type": "configmaps", "resource_name": "am", "namespace": "shop"}, bearer())
		answers[c] = sent(t, out, err)
		cancel()
	}
	if answers["a"] != answers["z"] {
		t.Errorf("describe depends on the secret values:\n%.900s\n%.900s", answers["a"], answers["z"])
	}
	if !strings.Contains(answers["a"], "api_token") || !strings.Contains(answers["a"], "plain") {
		t.Errorf("the description is gone: %s", answers["a"])
	}
}

// A call's end waits for a masking under way: what reads the number table next is alone with it.
func TestARunsEndWaitsForItsMasking(t *testing.T) {
	secretsMasked(t)
	throughKubectl(t)
	cluster := secretCluster(t, "a")
	listed := make(chan struct{}, 1)
	inner := cluster.Config.Handler
	cluster.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inner.ServeHTTP(w, r)
		if strings.HasSuffix(r.URL.Path, "/configmaps") {
			listed <- struct{}{}
		}
	})
	ctx, cancel := callOn(t, cluster.URL)
	defer cancel()
	numbersLock.Lock() // the masking of the list waits here
	locked := true
	defer func() {
		if locked {
			numbersLock.Unlock()
		}
	}()
	back := make(chan struct{})
	go func() {
		defer close(back)
		_, _ = runKubectl(withComputedOutput(ctx), bearer(), "get", "configmaps", "-n", "shop", "-o", "jsonpath={.items[*].data.mode}")
	}()
	select {
	case <-listed:
	case <-time.After(20 * time.Second):
		t.Fatal("kubectl did not list")
	}
	time.Sleep(200 * time.Millisecond)
	cancel() // the chat closed
	select {
	case <-back:
		t.Error("the call ended while its answer was still being masked")
	case <-time.After(time.Second):
	}
	numbersLock.Unlock()
	locked = false
	select {
	case <-back:
	case <-time.After(10 * time.Second):
		t.Fatal("the call did not end after the masking")
	}
}

// kubectl asks a computed list in small pages: the proxy holds each page whole to mask it.
func TestAComputedListIsAskedInSmallPages(t *testing.T) {
	throughKubectl(t)
	secretsMasked(t)
	var limits []string
	cluster := secretCluster(t, "a")
	inner := cluster.Config.Handler
	front := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/configmaps") {
			limits = append(limits, r.URL.Query().Get("limit"))
		}
		inner.ServeHTTP(w, r)
	}))
	t.Cleanup(front.Close)
	ctx, cancel := callOn(t, front.URL)
	defer cancel()
	if _, err := handleGetResources(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "output": "custom-columns=M:.data.mode"}, bearer()); err != nil {
		t.Fatal(err)
	}
	if _, err := handleTabularQuery(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "columns": "M:.data.mode"}, bearer()); err != nil {
		t.Fatal(err)
	}
	// the size check before a list asks for one object; the two reads themselves ask for 50
	asked := map[string]int{}
	for _, l := range limits {
		asked[l]++
	}
	if asked["50"] != 2 || asked["500"] != 0 {
		t.Errorf("page sizes asked: %q", limits)
	}
}

// kubectl reads a sorted list in one, so a list past what is masked at once says what to leave out.
func TestASortedListTooLargeSaysToLeaveOutTheSort(t *testing.T) {
	secretsMasked(t)
	throughKubectl(t)
	old := computedBodyMax
	computedBodyMax = 1 << 8 // the fixture's list is larger than this
	t.Cleanup(func() { computedBodyMax = old })
	ctx, cancel := callOn(t, secretCluster(t, "a").URL)
	defer cancel()
	out, err := handleTabularQuery(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "columns": "M:.data.mode", "sort_by": ".metadata.name"}, bearer())
	got := out
	if err != nil {
		got = err.Error()
	}
	if !strings.Contains(got, "too large to mask") || !strings.Contains(got, "leave out sort_by") {
		t.Errorf("answered: %s", got)
	}
}

// A placeholder written by the read's masking reads as the answer's masking writes one.
func TestPlaceholdersReadAsBeforeInAJSONAnswer(t *testing.T) {
	secretsMasked(t)
	fakeKubectl(t, func([]string) (string, error) { return secretList("a"), nil })
	out, err := handleJQQuery(ctxFor("c1"), map[string]interface{}{"resource_type": "configmaps", "namespace": "shop",
		"jq": `.items[] | select(.kind=="ConfigMap") | {t: .data.api_token, both: ("<a & b> " + .data.api_token), plain: "<a & b>"}`}, bearer())
	got := sent(t, out, err)
	for _, want := range []string{`"t":"<REDACTED`, `"both":"<a & b> <REDACTED`, `"plain":"\u003ca \u0026 b\u003e"`} {
		if !strings.Contains(strings.ReplaceAll(got, `": "`, `":"`), want) {
			t.Errorf("no %s in %s", want, got)
		}
	}
	for in, want := range map[string]string{
		`{"a":"\u003cREDACTED\u003e \\u003c \"\u003cEMAIL_1\u003e"}`: `{"a":"<REDACTED> \\u003c \"<EMAIL_1>"}`,
		`{"a":"\u003cEMAIL_x\u003e"}`:                                `{"a":"\u003cEMAIL_x\u003e"}`,
		`{"a":"\\u003cREDACTED"}`:                                    `{"a":"\\u003cREDACTED"}`,
	} {
		if got := readablePlaceholders(in); got != want {
			t.Errorf("%s became %s, want %s", in, got, want)
		}
	}
}
