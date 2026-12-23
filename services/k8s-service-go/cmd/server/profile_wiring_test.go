package main

import (
	"os"
	"strings"
	"testing"
)

// main.go gives the profile store the cluster registry's stores (the OwnStores hook of W-12): without these two lines
// a registered profile store is never read and features.profileStore lists none of the clusters that have one.
func TestMainWiresTheProfileStoresOfTheRegistry(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"store.OwnStores = k8sSvc.ProfileStores", "store.OwnStoreClusters = k8sSvc.ProfileStoreClusters"} {
		if !strings.Contains(string(src), want) {
			t.Errorf("main.go does not wire %q", want)
		}
	}
}
