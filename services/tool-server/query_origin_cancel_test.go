package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// An AI read of the query pool says it is the AI's, so the pool counts it apart from the screens.
func TestAnAIQueryReadSaysItIsTheAIs(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"available":true,"results":[]}`
	})
	_, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": "up"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 {
		t.Fatalf("reads = %d, want 1", len(*seen))
	}
	if got := (*seen)[0].Header.Get(queryOriginHeader); got != "ai" {
		t.Fatalf("%s = %q, want ai", queryOriginHeader, got)
	}
}

// Stopping a chat ends the call to tool-server, and the read it made of k8s-service ends with it.
func TestACancelledToolCallEndsItsReadOfTheQueryPool(t *testing.T) {
	reached := make(chan struct{})
	left := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(reached)
		<-r.Context().Done()
		close(left)
	}))
	orig := k8sServiceURL
	k8sServiceURL = srv.URL
	t.Cleanup(func() { k8sServiceURL = orig; srv.Close() })

	ctx, cancel := context.WithCancel(ctxFor("c1"))
	done := make(chan error, 1)
	go func() {
		_, err := handlePrometheusQuery(ctx, map[string]interface{}{"promql": "up", "range": true}, bearer())
		done <- err
	}()
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		t.Fatal("the read never reached the pool")
	}
	cancel()
	select {
	case <-left:
	case <-time.After(5 * time.Second):
		t.Fatal("the pool's read kept going after the call was cancelled")
	}
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("a cancelled call returned no error")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the cancelled call did not return")
	}
}
