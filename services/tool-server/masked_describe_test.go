package main

import (
	"fmt"
	"strings"
	"testing"
)

// A describe lists an object's pods beside it: pages small enough to mask.
func TestADescribeReadsSmallPages(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "Name: data\n", nil })
	if _, err := handleDescribeResource(ctxFor("c1"), map[string]interface{}{"resource_type": "pvc", "resource_name": "data", "namespace": "shop"}, bearer()); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(*calls); !strings.Contains(got, computedChunk) {
		t.Errorf("describe asks no page size: %s", got)
	}
}
