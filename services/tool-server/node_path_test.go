package main

import (
	"net/url"
	"strings"
	"testing"
)

// The node's name is one segment of the path kubectl get --raw reads: a "?" or "#" in it must not end the path there.
func TestNodeNameStaysOneSegmentOfTheRawPath(t *testing.T) {
	for name, call := range map[string]func(node string) error{
		"stats summary": func(node string) error {
			_, err := handleNodesStatsSummary(ctxFor("c1"), map[string]interface{}{"node": node}, bearer())
			return err
		},
		"node log": func(node string) error {
			_, err := handleNodesLog(ctxFor("c1"), map[string]interface{}{"node": node}, bearer())
			return err
		},
	} {
		for _, node := range []string{"n1?watch=true", "n1#x"} {
			calls := fakeKubectl(t, func(args []string) (string, error) { return "{}", nil })
			if err := call(node); err != nil {
				t.Fatalf("%s %q: %v", name, node, err)
			}
			args := (*calls)[0]
			raw, err := url.Parse(args[len(args)-1])
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(raw.Path, "/api/v1/nodes/"+node+"/proxy/") {
				t.Errorf("%s %q: kubectl reads %q", name, node, raw.Path)
			}
		}
	}
}
